import { useCallback, useEffect, useRef, useState } from 'react'
import type { Action, Recipe, RecipeBook, RecipeCard } from '../../../shared/recipes'
import { Button } from '../../kit/button'
import { Segments } from '../../kit/choice'
import { Dialog } from '../../kit/dialog'
import { Labelled } from '../../kit/field'
import { Icon } from '../../kit/icon'
import { Select } from '../../kit/menu'
import { SavedArea } from '../../kit/setting'
import { AgentGlyph } from '../../kit/status'
import { Chip, Muted } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { useRoot } from '../../lib/nav'
import { agentOf, offered, useAgents } from '../agents/agents'
import { EffortPick, ModelPick } from '../agents/picks'
import styles from './recipes.module.css'

const EMPTY: Recipe = { agent: null, model: null, effort: null, template: null }
const NAMES: Record<Action, string> = {
  commitMessage: 'recipe.commit_message', pullRequest: 'recipe.pull_request', fixCommitFailure: 'recipe.fix_commit', resolveConflicts: 'recipe.resolve_conflicts', fixChecks: 'recipe.fix_checks', resolveComments: 'recipe.resolve_comments',
  updateDesigns: 'recipe.update_designs'
}

/** Who writes commit messages and pull requests, who repairs what fails, and in which words they are asked: for every project, or for this one. */
export default function Recipes({ action = 'commitMessage', onClose }: { action?: Action; onClose: () => void }) {
  const root = useRoot()
  const [book, setBook] = useState<RecipeBook>()
  const [chosen, setChosen] = useState(action)
  const [mine, setMine] = useState(false)
  const read = useCallback(() => attempt(async () => setBook(await api.recipes.book(root))), [root])
  useEffect(() => void read(), [read])
  const card = book?.cards.find(({ action }) => action === chosen)
  const save = (recipe: Recipe): void => void attempt(async () => {
    await api.recipes.save(mine ? root : null, chosen, recipe)
    await read()
  })
  return (
    <Dialog title={t('recipe.title')} width={760} onClose={onClose}>
      <div className={styles.body}>
        <div role="listbox" aria-label={t('recipe.title')} className={styles.list}>
          {book?.cards.map(({ action, global, own }) => {
            const changed = global || own ? t('recipe.changed') : undefined
            return <button key={action} type="button" role="option" aria-selected={action === chosen} aria-description={changed} data-tip={changed} className={styles.action} onClick={() => setChosen(action)}><span>{t(NAMES[action])}</span>{changed && <Icon name="pencil" size={12} />}</button>
          })}
        </div>
        {card && (
          <div className={styles.form}>
            {root !== null && <Segments className={styles.scope} label={t('recipe.scope')} value={mine ? 'mine' : 'all'} items={[{ value: 'all', label: t('recipe.global') }, { value: 'mine', label: t('recipe.repo') }]} onChange={(next) => setMine(next === 'mine')} />}
            <Form key={`${chosen} ${mine}`} card={card} mine={mine} onSave={save} />
            {!mine && <Others book={book!} action={chosen} />}
          </div>
        )}
      </div>
    </Dialog>
  )
}

function Form({ card, mine, onSave }: { card: RecipeCard; mine: boolean; onSave: (recipe: Recipe) => void }) {
  const list = useAgents()
  const words = useRef<HTMLTextAreaElement>(null)
  const saved = mine ? card.own : card.global
  const recipe = saved ?? EMPTY
  // What stands where this one says nothing.
  const under = (mine ? card.global : null) ?? EMPTY
  if (!list) return null
  const usual = under.agent ?? list.default_agent
  const agent = agentOf(list, recipe.agent ?? usual)
  const insert = (name: string): void => {
    words.current!.focus()
    // As if typed: it can be undone, and the field hears of it.
    document.execCommand('insertText', false, `{${name}}`)
  }
  return (
    <>
      <div className={styles.who}>
        <Labelled label={t('recipe.agent')}>
          <Select
            name={t('recipe.agent')} value={recipe.agent ?? ''} onChange={(id) => onSave({ ...recipe, agent: offered(list, usual).find((one) => one.id === id)?.id ?? null, model: null, effort: null })}
            options={[{ value: '', label: t('picker.default_is', { what: agentOf(list, usual)?.name ?? usual }) }, ...offered(list, recipe.agent ?? undefined).map(({ id, name }) => ({ value: id, label: name, lead: <AgentGlyph agent={id} name={name} size={16} /> }))]}
          />
        </Labelled>
        {/* A model belongs to an agent: with one chosen it stays, also when another becomes the default. */}
        {agent && <Labelled label={t('recipe.model')}><ModelPick agent={agent} value={recipe.model ?? 'default'} onChange={(model) => onSave({ ...recipe, ...(model === 'default' ? { model: null } : { agent: agent.id, model }), effort: null })} /></Labelled>}
        {agent && !card.writes && <Labelled label={t('recipe.effort')}><EffortPick agent={agent} model={recipe.model ?? 'default'} value={recipe.effort ?? 'default'} onChange={(effort) => onSave({ ...recipe, ...(effort === 'default' ? { effort: null } : { agent: agent.id, effort }) })} /></Labelled>}
      </div>
      {!card.writes && <Muted>{t('recipe.launch_note')}</Muted>}
      <Labelled label={t('recipe.template')}>
        <SavedArea ref={words} rows={7} maxRows={14} aria-label={t('recipe.template')} placeholder={under.template ?? t('recipe.template_default', { basePrompt: '{basePrompt}' })} value={recipe.template ?? ''} onSave={(text) => onSave({ ...recipe, template: text.trim() ? text : null })} />
      </Labelled>
      <div className={styles.names}>
        <Muted>{t('recipe.insert')}</Muted>
        {card.variables.map((name) => <Chip key={name} outline onMouseDown={(event) => event.preventDefault()} onClick={() => insert(name)}><code>{`{${name}}`}</code></Chip>)}
      </div>
      {saved && <div><Button small icon="undo-2" onClick={() => onSave(EMPTY)}>{t(mine ? 'recipe.forget_own' : 'recipe.built_in')}</Button></div>}
    </>
  )
}

/** Which projects do this in their own way: what is changed here does not reach them. */
function Others({ book, action }: { book: RecipeBook; action: Action }) {
  const folders = book.others.filter(({ actions }) => actions.includes(action)).map(({ folder }) => folder)
  if (book.cards.some((card) => card.action === action && card.own)) folders.unshift(t('recipe.repo'))
  return folders.length > 0 && <div className={styles.others}><span>{t('recipe.overrides')}</span>{folders.map((folder) => <span key={folder}>{folder}</span>)}</div>
}
