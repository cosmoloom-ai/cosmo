/** The intent (`.cosmo/intent.md`): what the user wants, in their words, written after a short interview. */

import fs from 'node:fs'
import type { Store } from '../store'
import { type Fields, fields, listOf, str } from '../util/fields'
import { jsonArray } from './reply'

const FILE = 'intent.md'
const INTERVIEW = 'interview.json'

export const intent = (store: Store): string => store.readText(FILE)
export const saveIntent = (store: Store, text: string): void => store.writeText(FILE, text)

export interface Question {
  question: string
  /** A likely answer, shown as a hint. */
  suggestion: string
  answer: string
}

const Question = {
  from: (raw: unknown): Question => {
    const f: Fields = fields(raw)
    return { question: str(f.question, '').trim(), suggestion: str(f.suggestion, ''), answer: str(f.answer, '') }
  },
}

/** The interview so far: the rough idea and the questions about it. */
export interface Interview {
  idea: string
  questions: Question[]
}

export const Interview = {
  default: (): Interview => ({ idea: '', questions: [] }),
  from: (raw: unknown): Interview => {
    const f = fields(raw)
    return { idea: str(f.idea, ''), questions: listOf(Question.from)(f.questions) }
  },
}

export const interview = (store: Store): Interview => store.readJson(INTERVIEW, Interview.from)
export const saveInterview = (store: Store, value: Interview): void => store.writeJson(INTERVIEW, value)
export const clearInterview = (store: Store): void => fs.rmSync(store.path(INTERVIEW), { force: true })

/** Asks for the questions. `platform` is the `platformSection`: one the manifest fixed is not asked again. */
export function interviewPrompt(idea: string, platform: string): string {
  const fixed = platform.startsWith('## ') ? ' The platform is already fixed (below): do not ask about it.' : ''
  return `A user wants to build software and described it in their own words below. Before anything is written down, ask the 3–6 short questions whose answers would change the requirements most (users, core workflow, scale, platforms, data, integrations, constraints). Skip what the description already answers.${fixed} One question each, plain language.

Return ONLY a JSON array, no prose, no code fences:
[{"question":"Who will use it day to day?","suggestion":"a short likely answer"}]

## The user's description
${idea}

${platform}`
}

const MAX_QUESTIONS = 8

export function parseQuestions(reply: string): Question[] {
  const questions = jsonArray(reply).map((q) => Question.from(q)).filter((q) => q.question).slice(0, MAX_QUESTIONS)
  if (!questions.length) throw new Error('no questions in the reply')
  return questions
}

export function intentPrompt({ idea, questions }: Interview, platform: string): string {
  const answers = questions.map((q) => `- Q: ${q.question.trim()}\n  A: ${q.answer.trim() || '(no answer; leave it open)'}\n`).join('')
  return `Write the intent of this software project from the user's description and their answers. It is the first thing every agent and teammate reads.

Format: Markdown, under 250 words. One short paragraph saying what it is, for whom and on which platform, then a few bullet points for goals, scope and constraints. Use the user's words and decisions; do not invent features; no requirement ids; no headings.

Return ONLY the Markdown.

## Description
${idea.trim()}

## Answers
${answers}
${platform}`
}
