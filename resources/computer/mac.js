// Computer use on macOS, for `osascript -l JavaScript` (src/core/computer/mac.ts): the windows and elements of other apps through the
// Accessibility interface. A line of JSON comes in for each question ({id, method, args}), and one goes out ({id, result} or {id, error}).

ObjC.import('ApplicationServices')
ObjC.import('AppKit')
// Mind that the bridge gives the whole numbers of Cocoa as text: `Number()` before a comparison.
ObjC.bindFunction('CGPreflightScreenCaptureAccess', ['bool', []])
ObjC.bindFunction('CGPreflightPostEventAccess', ['bool', []])
ObjC.bindFunction('AXValueGetValue', ['bool', ['id', 'unsigned int', 'void *']])
ObjC.bindFunction('CGEventKeyboardSetUnicodeString', ['void', ['void *', 'unsigned long', 'void *']])
// The number that the window server has for a window; `screencapture` takes no other.
ObjC.bindFunction('_AXUIElementGetWindow', ['int', ['id', 'unsigned int *']])

const ON_SCREEN = 1, WITHOUT_DESKTOP = 16
const UTF16 = 0x94000100
const PRESSED = 0, DISAPPEARED = -25202, NO_ANSWER = -25204, NOT_ALLOWED = -25211
/** An app that hangs must not hold up the others. */
const PATIENCE_S = 2
const DEEPEST = 100

const everything = $.AXUIElementCreateSystemWide()
$.AXUIElementSetMessagingTimeout(everything, PATIENCE_S)

function check(code) {
  if (code === NOT_ALLOWED) throw new Error('not allowed')
  if (code === DISAPPEARED) throw new Error('the element is gone')
  if (code !== 0) throw new Error(`Accessibility error ${code}`)
}

// ---- what an attribute holds

const PLAIN = ['string', 'number', 'boolean']
/** Text, a number or a truth; null for none, and for an error in its place. */
function plain(held) {
  const value = held === null ? null : ObjC.unwrap(held)
  return PLAIN.includes(typeof value) ? value : null
}

const [POINT, SIZE] = [1, 2]
/** A place on the screen, or a size: two numbers; null for none. */
function pair(held, type) {
  const bytes = $.NSMutableData.dataWithLength(16)
  if (held === null || !$.AXValueGetValue(held, type, bytes.mutableBytes)) return null
  const { x, y } = $.NSValue.valueWithBytesObjCType(bytes.bytes, '{CGPoint=dd}').pointValue
  return [x, y]
}

/** Whole pixels: left, top, right, bottom; null for what has no place. */
function rectOf(at, size) {
  const [from, long] = [pair(at, POINT), pair(size, SIZE)]
  return from && long && [from[0], from[1], from[0] + long[0], from[1] + long[1]].map(Math.round)
}

function attribute(element, name) {
  const held = Ref()
  return $.AXUIElementCopyAttributeValue(element, $(name), held) === 0 ? ObjC.castRefToObject(held[0]) : null
}
const text = (value) => (value === null ? '' : String(value))
const list = (held) => (held === null ? [] : listOf(held))
function listOf(array) {
  const all = []
  for (let i = 0, count = Number(array.count); i < count; i++) all.push(array.objectAtIndex(i))
  return all
}

const ATTRIBUTES = ['AXRole', 'AXSubrole', 'AXTitle', 'AXDescription', 'AXPlaceholderValue', 'AXHelp', 'AXValue', 'AXEnabled', 'AXDisclosing', 'AXExpanded', 'AXPosition', 'AXSize', 'AXVisibleRows', 'AXChildren']
const NAMES = $(ATTRIBUTES)

/** What is asked of an element, by its attribute, in one question to its app; null: it does not answer. */
function describe(element) {
  const held = Ref()
  const code = $.AXUIElementCopyMultipleAttributeValues(element, NAMES, 0, held)
  if (code === NOT_ALLOWED) check(code)
  if (code !== 0) return null
  const [children, rows, size, at, ...values] = listOf(ObjC.castRefToObject(held[0])).reverse()
  const inside = (array) => (array.isKindOfClass($.NSArray) ? listOf(array) : [])
  const said = Object.fromEntries(values.reverse().map((value, i) => [ATTRIBUTES[i], plain(value)]))
  // Of a long list only the rows in sight: the others are thousands.
  const inSight = inside(rows)
  return { said, rect: rectOf(at, size) ?? [0, 0, 0, 0], inside: inSight.length ? inSight : inside(children) }
}

// ---- windows

/** The windows by their numbers, from the last question for them. */
const windowsNow = new Map()

const shown = (option) => ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(option | WITHOUT_DESKTOP, 0))).filter((one) => one.kCGWindowLayer === 0)

function windowNumber(element) {
  const number = Ref()
  return $._AXUIElementGetWindow(element, number) === 0 ? number[0] : 0
}

function windows() {
  if (!$.AXIsProcessTrusted()) throw new Error('not allowed')
  const order = shown(ON_SCREEN).map((one) => one.kCGWindowNumber)
  const pids = [...new Set(shown(0).map((one) => one.kCGWindowOwnerPID))]
  windowsNow.clear()
  const all = pids.flatMap(windowsOf)
  const place = ({ id }) => (order.includes(id) ? order.indexOf(id) : order.length)
  return all.sort((a, b) => place(a) - place(b))
}

function windowsOf(pid) {
  const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid)
  const NO_WINDOWS = 2
  if (app.isNil() || Number(app.activationPolicy) === NO_WINDOWS) return []
  const path = app.bundleURL.isNil() ? app.localizedName.js : app.bundleURL.path.js
  return list(attribute($.AXUIElementCreateApplication(pid), 'AXWindows')).flatMap((element) => {
    const id = windowNumber(element)
    const rect = rectOf(attribute(element, 'AXPosition'), attribute(element, 'AXSize'))
    if (!id || !rect) return []
    windowsNow.set(id, { element, pid })
    const [left, top, right, bottom] = rect
    return [{ id, pid, title: text(plain(attribute(element, 'AXTitle'))), path, left, top, right, bottom, minimized: plain(attribute(element, 'AXMinimized')) === true }]
  })
}

function windowOf(id) {
  if (!windowsNow.has(id)) windows()
  const found = windowsNow.get(id)
  if (!found) throw new Error('the window is gone')
  return found
}

// ---- the elements of a window

/** The elements of the last `read`, which the other questions mean by their place. */
let elements = []

const WRITABLE = new Set(['AXTextField', 'AXTextArea', 'AXComboBox', 'AXSlider', 'AXIncrementor', 'AXScrollBar', 'AXSplitter'])
const SELECTABLE = new Set(['AXRow', 'AXCell', 'AXRadioButton'])

/** The apps that were asked for their pages. Asked again before they are ready, they begin anew: read often, they would never be. */
const askedForPages = new Set()
const PAGES_WITHIN_S = 5, LOOK_AGAIN_S = 0.2

/** Apps made with web technology tell what is in their pages only when somebody asks for it, some seconds later. */
function askForPages(window, pid) {
  if (askedForPages.has(pid)) return
  askedForPages.add(pid)
  // The others do not know the word.
  if ($.AXUIElementSetAttributeValue($.AXUIElementCreateApplication(pid), $('AXManualAccessibility'), $(true)) !== 0) return
  for (let waited = 0; waited < PAGES_WITHIN_S && !hasPage(window, 0); waited += LOOK_AGAIN_S) delay(LOOK_AGAIN_S)
}

function hasPage(element, depth) {
  const inside = depth > DEEPEST ? [] : list(attribute(element, 'AXChildren'))
  return (inside.length > 0 && plain(attribute(element, 'AXRole')) === 'AXWebArea') || inside.some((one) => hasPage(one, depth + 1))
}

function read(id, max) {
  const { element, pid } = windowOf(id)
  askForPages(element, pid)
  elements = []
  const found = []
  const visit = (at, depth) => {
    if (elements.length >= max || depth > DEEPEST) return
    const told = describe(at)
    if (!told) {
      if (depth === 0) throw new Error('the window does not answer')
      return
    }
    elements.push(at)
    found.push({ depth, children: told.inside.length, rect: told.rect, ...elementOf(at, told.said) })
    for (const child of told.inside) visit(child, depth + 1)
  }
  visit(element, 0)
  return found
}

function attributeNames(element) {
  const held = Ref()
  return $.AXUIElementCopyAttributeNames(element, held) === 0 ? ObjC.deepUnwrap(ObjC.castRefToObject(held[0])) : []
}

function elementOf(at, said) {
  const names = Ref()
  const actions = said.AXRole === 'AXStaticText' || $.AXUIElementCopyActionNames(at, names) !== 0 ? [] : ObjC.deepUnwrap(ObjC.castRefToObject(names[0]))
  const settable = (name) => {
    const may = Ref('bool')
    return $.AXUIElementIsAttributeSettable(at, $(name), may) === 0 && Boolean(may[0])
  }
  // Every element of a web page says that it is not open; only one that can be opened has the word among its attributes.
  const known = said.AXDisclosing === null && said.AXExpanded === null ? [] : attributeNames(at)
  const [disclosing, expanded] = ['AXDisclosing', 'AXExpanded'].map((name) => (known.includes(name) ? said[name] : null))
  const can = [
    ...actions,
    ...(WRITABLE.has(said.AXRole) && settable('AXValue') ? ['set AXValue'] : []),
    ...(SELECTABLE.has(said.AXRole) && settable('AXSelected') ? ['set AXSelected'] : []),
    ...(disclosing === null ? [] : ['set AXDisclosing']),
    ...(expanded !== null && settable('AXExpanded') ? ['set AXExpanded'] : []),
    ...(said.AXRole === 'AXScrollArea' && [true, false].some((across) => attribute(at, barName(across)) !== null) ? ['scroll'] : [])
  ]
  return {
    role: text(said.AXRole), subrole: text(said.AXSubrole), can, disabled: said.AXEnabled === false || said.AXEnabled === 0,
    name: [said.AXTitle, said.AXDescription, said.AXPlaceholderValue, said.AXHelp].map(text).find((one) => one.trim()) ?? '',
    value: typeof said.AXValue === 'boolean' ? String(Number(said.AXValue)) : text(said.AXValue),
    expanded: (disclosing ?? expanded) === null ? null : Boolean(disclosing ?? expanded)
  }
}

function perform(at, action) {
  const code = $.AXUIElementPerformAction(elements[at], $(action))
  // A button that opens a menu or a question answers only when that is closed again: it was pressed.
  if (code !== NO_ANSWER) check(code)
}

const set = (at, name, value) => check($.AXUIElementSetAttributeValue(elements[at], $(name), $(value)))

const MOST_STEPS = 200

/** Sliders of web pages take no number, only steps. */
function setNumber(at, wanted) {
  set(at, 'AXValue', wanted)
  const now = () => Number(plain(attribute(elements[at], 'AXValue')))
  let value = now()
  for (let step = 0; step < MOST_STEPS && value !== wanted; step++) {
    const isLess = value < wanted
    if ($.AXUIElementPerformAction(elements[at], $(isLess ? 'AXIncrement' : 'AXDecrement')) !== 0) return
    // The app has to do it first.
    delay(0.05)
    const next = now()
    // At its end, or past what was wanted: between two steps there is nothing.
    if (next === value || next < wanted !== isLess) return
    value = next
  }
}

/** There is no caret here: the text goes at the end. */
const append = (at, more) => set(at, 'AXValue', text(plain(attribute(elements[at], 'AXValue'))) + more)

const barName = (across) => (across ? 'AXHorizontalScrollBar' : 'AXVerticalScrollBar')

/** A bar goes from 0 to 1; a page is what one sees of what there is. */
function bar(at, across) {
  const held = attribute(elements[at], barName(across))
  if (held === null) return null
  const length = (element) => pair(attribute(element, 'AXSize'), SIZE)?.[across ? 0 : 1] ?? 0
  const [content] = list(attribute(elements[at], 'AXContents'))
  const [seen, whole] = [length(elements[at]), content ? length(content) : 0]
  return { value: Number(plain(attribute(held, 'AXValue')) ?? 0), min: 0, max: 1, page: whole > seen ? seen / (whole - seen) : 1 }
}

const scrollTo = (at, across, value) => check($.AXUIElementSetAttributeValue(attribute(elements[at], barName(across)), $('AXValue'), $(value)))

// ---- the real keyboard and pointer

/** Where the user allowed only some apps, macOS drops what is pressed without a word. */
function needsInput() {
  if (!$.CGPreflightPostEventAccess()) throw new Error('no input')
}

function foreground() {
  const app = attribute(everything, 'AXFocusedApplication')
  const window = app && (attribute(app, 'AXFocusedWindow') ?? attribute(app, 'AXMainWindow'))
  if (window) return windowNumber(window)
  return shown(ON_SCREEN)[0]?.kCGWindowNumber ?? 0
}

function raise(id) {
  const { element, pid } = windowOf(id)
  $.AXUIElementSetAttributeValue(element, $('AXMinimized'), $(false))
  $.AXUIElementSetAttributeValue($.AXUIElementCreateApplication(pid), $('AXFrontmost'), $(true))
  $.AXUIElementPerformAction(element, $('AXRaise'))
}

const LETTER_KEYS = 51

/** The key with this character on the keyboard the user has chosen. */
function codeOf(character) {
  for (let code = 0; code < LETTER_KEYS; code++) {
    const event = $.CGEventCreateKeyboardEvent($(), code, true)
    if ($.NSEvent.eventWithCGEvent(event).charactersIgnoringModifiers.js === character) return code
  }
  throw new Error(`no key for ${character} on this keyboard`)
}

function eventsOf({ code, character, text: typed, flags }) {
  const key = code ?? (character === undefined ? 0 : codeOf(character))
  return [true, false].map((isDown) => {
    const event = $.CGEventCreateKeyboardEvent($(), key, isDown)
    if (typed !== undefined) {
      const units = $(typed).dataUsingEncoding(UTF16)
      $.CGEventKeyboardSetUnicodeString(event, units.length / 2, units.bytes)
    }
    // The arrows and function keys bring marks of their own.
    $.CGEventSetFlags(event, (typed === undefined ? $.CGEventGetFlags(event) : 0) | flags)
    return event
  })
}

function keys(strokes) {
  needsInput()
  const events = strokes.map(eventsOf)
  for (const pair of events) {
    for (const event of pair) $.CGEventPost(PRESSED, event)
    delay(0.005)
  }
  return true
}

/** Click a point, then put the pointer back. */
function click(id, x, y) {
  needsInput()
  const there = Ref()
  if ($.AXUIElementCopyElementAtPosition(everything, x, y, there) !== 0) return 'elsewhere'
  const pid = Ref('int')
  $.AXUIElementGetPid(there[0], pid)
  if (pid[0] !== windowOf(id).pid) return 'elsewhere'
  const LEFT = 0, DOWN = 1, UP = 2, MOVED = 5
  const before = $.CGEventGetLocation($.CGEventCreate($()))
  for (const kind of [MOVED, DOWN, UP]) $.CGEventPost(PRESSED, $.CGEventCreateMouseEvent($(), kind, { x, y }, LEFT))
  delay(0.05)
  $.CGWarpMouseCursorPosition(before)
  return 'ok'
}

const permissions = () => ({ accessibility: Boolean($.AXIsProcessTrusted()), input: Boolean($.CGPreflightPostEventAccess()), screen: Boolean($.CGPreflightScreenCaptureAccess()) })

// ---- questions and answers

const METHODS = { permissions, windows, read, perform, set, setNumber, append, bar, scrollTo, foreground, raise, keys, click }

function answer(line) {
  const { id, method, args } = JSON.parse(line)
  try {
    return { id, result: METHODS[method](...args) ?? null }
  } catch (e) {
    return { id, error: e.message ?? String(e) }
  }
}

const [input, output] = [$.NSFileHandle.fileHandleWithStandardInput, $.NSFileHandle.fileHandleWithStandardOutput]
const heard = $.NSMutableData.data
for (;;) {
  const data = input.availableData
  if (Number(data.length) === 0) break
  heard.appendData(data)
  const lines = $.NSString.alloc.initWithDataEncoding(heard, $.NSUTF8StringEncoding)
  // The rest of a long question is still to come.
  if (lines.isNil() || !lines.js.endsWith('\n')) continue
  heard.setLength(0)
  for (const line of lines.js.trim().split('\n')) output.writeData($(JSON.stringify(answer(line)) + '\n').dataUsingEncoding($.NSUTF8StringEncoding))
}
