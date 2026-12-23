/** Class names joined; what is not a string is left out: `cx(styles.row, open && styles.open)`. */
export const cx = (...names: (string | false | null | undefined)[]): string => names.filter(Boolean).join(' ')
