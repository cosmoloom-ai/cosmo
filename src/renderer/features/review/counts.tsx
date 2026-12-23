import styles from './review.module.css'

/** Added and removed lines. */
export const LineCounts = ({ added, removed, tip }: { added: number; removed: number; tip?: string }) =>
  added + removed > 0 ? <span className={styles.counts} data-tip={tip}><span>+{added}</span><span>−{removed}</span></span> : null
