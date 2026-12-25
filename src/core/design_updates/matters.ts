import type { Part } from './choices'
import type { Change } from './code_seen'
import { type Doc, nameKey } from './documents'

/**
 * Which changes of the code can make a document wrong, by rules and without a model: most changes are inside a function and cost nothing here.
 * What is let through is only looked at more closely, so when in doubt it is.
 */

/** Lines that say what there is: a type, a function, something that is used from elsewhere, a table, a resource. */
const DECLARES = new RegExp(
  '^[+-]\\s*(?:@\\w|#include\\b|(?:(?:export|default|public|private|protected|internal|static|abstract|final|async|pub(?:\\([^)]*\\))?|open|data|sealed|override|declare)\\s+)*' +
  '(?:class|interface|struct|enum|type|trait|impl|function|func|fn|def|fun|protocol|record|module|namespace|package|import|from|use|using|include|require|model|message|service|rpc|resource|entity|component|process|architecture)\\b' +
  '|(?:public|private|protected|internal)\\s|(?:create|alter|drop)\\s+\\w|(?:export\\s+)?(?:const|let|var|val)\\s+\\w+[^=]*=\\s*(?:async\\b|\\(|function\\b|new\\b|create|define))', 'im')
/** A path of a server, a route by an annotation, bytes put together or taken apart. */
const CALLED = /['"`]\/[\w:{[*]|@(?:\w+\.)?(?:get|post|put|patch|delete|route|websocket|\w*mapping|controller)\b|\b(?:DataView|Buffer|struct\.(?:un)?pack|htons|htonl|(?:read|write)U?Int\d*)\b/i
/** `total: number`, `Money total;`, `total numeric`, what a request is answered with: lines that say what something consists of. */
const SHAPE = /^[+-]\s*(?:(?:readonly|static|final|val|var|let|const|mut)\s+)*["']?[\w$]+["']?[?!]?\s*:\s*\S|^[+-]\s*(?!return\b|await\b|throw\b|else\b|case\b|new\b)[\w.<>[\]]+[?*&]?\s+[\w$]+\s*(?:[;,=`)]|$|\w+)|\bjson\b|\bstatus\w*\b.*\d{3}/i
/** Something is decided or called there. */
const STEP = /\b(?:if|else|elif|switch|case|match|when|throw|raise|return|await|yield|catch|except|for|while)\b|\w\s*\(/
/** What people see is made there. */
const VIEW_FILE = /\.(html?|css|scss|sass|less|styl|jsx|tsx|vue|svelte|astro|xaml|cshtml|razor|erb|ejs|hbs|twig|pug|heex)$/i
const VIEW_PLACE = /(screen|page|view|widget|layout|component|template|theme|form|dialog)/i
const VIEW_CODE = /<\/?[a-z][\w-]*[\s>/]|Widget build|@Composable|some View|innerHTML/
const COMMENT = /^[+-]\s*(\/\/|#(?!include)|\*|\/\*|<!--|--(\s|$)|$)/

/** Without lines that only say something about the code. */
const touched = ({ text }: Change): string[] => text.split('\n').filter((line) => /^[+-]/.test(line) && !COMMENT.test(line))

/** Whether a document knows what the lines are in, or what is in them. The lines around them do not count: they have not changed. */
function names({ path, text }: Change, lines: readonly string[], docs: readonly Doc[]): boolean {
  const places = text.split('\n').filter((line) => line.startsWith('@@'))
  const words = new Set([...`${path} ${places.join(' ')} ${lines.join(' ')}`.matchAll(/[\p{L}_$][\p{L}\p{N}_$]{2,}/gu)].map(([word]) => nameKey(word)))
  return docs.some((doc) => [...doc.names].some((name) => words.has(name)))
}

/** Whether a change concerns the documents of a kind that there are. */
export function matters(part: Part, change: Change, docs: readonly Doc[]): boolean {
  if (docs.length === 0) return false
  const lines = touched(change)
  if (lines.length === 0) return change.how === 'moved' && part === 'diagrams'
  const isView = VIEW_FILE.test(change.path)
  const isStyle = /\.(css|scss|sass|less|styl)$/i.test(change.path)
  switch (part) {
    case 'screens':
      return isView || VIEW_PLACE.test(change.path) || lines.some((line) => VIEW_CODE.test(line))
    case 'contracts':
      return !isStyle && (lines.some((line) => CALLED.test(line)) || (lines.some((line) => SHAPE.test(line)) && names(change, lines, docs)))
    case 'diagrams':
      return !isStyle && (
        change.how !== 'changed' || lines.some((line) => DECLARES.test(line)) || (lines.some((line) => SHAPE.test(line)) && names(change, lines, docs)) ||
        (docs.some(({ flow }) => flow) && lines.some((line) => STEP.test(line)))
      )
  }
}

/** The lines of a file that say what is in it, for one too long to be shown. */
export const declared = ({ text }: Change): string[] => text.split('\n').filter((line) => DECLARES.test(line) || (/^[+-]/.test(line) && CALLED.test(line)))
