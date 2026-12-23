import { create } from 'zustand'
import { Confirm } from './dialog'

interface Question {
  title: string
  text?: string
  action: string
  danger?: boolean
  run: () => void | Promise<void>
}

const useQuestion = create<{ asked: Question | null }>(() => ({ asked: null }))

/** Asks the user before something that cannot be taken back, or that costs much. */
export const confirm = (asked: Question): void => useQuestion.setState({ asked })

/** Draws the question that is open. */
export function ConfirmHost() {
  const asked = useQuestion((state) => state.asked)
  if (!asked) return null
  const { run, ...words } = asked
  return <Confirm {...words} onClose={() => useQuestion.setState({ asked: null })} onConfirm={run} />
}
