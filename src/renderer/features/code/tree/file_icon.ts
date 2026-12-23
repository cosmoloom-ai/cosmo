import type { IconName } from '../../../kit/icon'
import { type FileKind, kindOf } from '../kinds'

const BY_KIND: Partial<Record<FileKind, IconName>> = { markdown: 'file-text', mermaid: 'workflow', picture: 'image', svg: 'image', table: 'table', notebook: 'notebook', pdf: 'file-text' }
const CODE = /\.(m|c)?[jt]sx?$|\.(py|rs|go|java|kt|swift|c|h|cc|cpp|hpp|cs|rb|php|sh|sql|html|css|scss|vue|svelte|lua|dart|zig|ex|exs|scala|r|jl)$/i
const DATA = /\.(json|jsonc|ya?ml|toml|xml|ini|env|lock)$|^\.env/i

export function iconOf(path: string): IconName {
  return BY_KIND[kindOf(path)] ?? (CODE.test(path) ? 'file-code' : DATA.test(path) ? 'braces' : 'file')
}
