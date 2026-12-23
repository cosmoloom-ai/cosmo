/** Notebooks: the file (`document`), what its cells put out (`output`), and running them. A window imports the first two only. */
export { Kernel, type KernelEvent } from './notebook/kernel'
export { installKernel, interpreters, type Python } from './notebook/python'
