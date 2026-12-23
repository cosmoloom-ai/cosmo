/** How the window names a picture of a project in an `<img>`: `cosmo-file://project/<root>/<path>`. */

export const SCHEME = 'cosmo-file'

const PICTURES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif'
}

/** The type of a picture the window can show; null for any other file. */
export const typeOfPicture = (path: string): string | null => PICTURES[/\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase() ?? ''] ?? null

/** The address of a picture. `version` changes with the file, or the window would go on showing the old one. */
export function pictureUrl(root: string, path: string, version = 0): string {
  const place = [root, ...path.split('/')].map(encodeURIComponent).join('/')
  return `${SCHEME}://project/${place}${version ? `?v=${version}` : ''}`
}
