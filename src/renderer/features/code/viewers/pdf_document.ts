import { getDocument, GlobalWorkerOptions, PDFDataRangeTransport, type PDFDocumentProxy, PDFWorker } from 'pdfjs-dist'
import { api } from '../../../lib/ipc'
import { readBytes } from './read_bytes'

/** A piece that is read ahead: with the end of the file, enough for the first pages of most. */
const PART = 1 << 18

/** Reads the parts of a file that are asked for. A large one is never in memory as a whole. */
class Parts extends PDFDataRangeTransport {
  constructor(private readonly root: string, private readonly path: string, size: number, first: Uint8Array, private readonly onFail: (error: Error) => void) {
    super(size, first)
  }
  override requestDataRange(begin: number, end: number): void {
    readBytes(this.root, this.path, begin, end).then((bytes) => this.onDataRange(begin, bytes), this.onFail)
  }
}

/** Fonts and letter tables that a PDF names but does not hold: they come with the app. */
class AppData {
  fetch = ({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> => api.files.pdfData(kind, filename)
}

export interface OpenPdf {
  pdf: PDFDocumentProxy
  close: () => void
}

/** Opens a PDF with workers of its own; they end with it. */
export async function openPdf(root: string, path: string, onFail: (error: Error) => void): Promise<OpenPdf> {
  const { size, bytes } = await api.files.bytes(root, path, 0, PART)
  const reader = new Worker(new URL('./pdf_reader_worker.ts', import.meta.url), { type: 'module' })
  const painter = new Worker(new URL('./pdf_painter_worker.ts', import.meta.url), { type: 'module' })
  GlobalWorkerOptions.rendererPorts = [painter]
  const task = getDocument({
    range: new Parts(root, path, size, bytes, onFail), worker: PDFWorker.create({ port: reader }), disableAutoFetch: true, disableStream: true, rangeChunkSize: PART,
    BinaryDataFactory: AppData, useWorkerFetch: false, cMapUrl: 'cmaps/', standardFontDataUrl: 'fonts/', wasmUrl: 'wasm/'
  })
  const close = (): void => {
    void task.destroy().catch(() => {}).finally(() => {
      reader.terminate()
      painter.terminate()
    })
  }
  try {
    return { pdf: await task.promise, close }
  } catch (error) {
    close()
    throw error
  }
}
