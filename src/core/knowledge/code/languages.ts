import { parser as cpp } from '@lezer/cpp'
import { parser as go } from '@lezer/go'
import { parser as java } from '@lezer/java'
import { parser as javascript } from '@lezer/javascript'
import type { LRParser } from '@lezer/lr'
import { parser as php } from '@lezer/php'
import { parser as python } from '@lezer/python'
import { parser as rust } from '@lezer/rust'

/** What a name in the code stands for. */
export type SymbolKind = 'function' | 'class' | 'type' | 'const' | 'heading'

export type LanguageId = 'js' | 'python' | 'go' | 'rust' | 'java' | 'c' | 'php' | 'other' | 'markdown'

/** A language with a parser: which nodes of its tree name something, and which only hold such nodes. */
export interface Grammar {
  parser: LRParser
  /** A node that names something, and the nodes its name is in, the best first. */
  names: Record<string, [kind: SymbolKind, ...name: string[]]>
  /** Nodes to look into: wrappers, and the bodies of classes. */
  into: ReadonlySet<string>
  /** Where the declaration ends and its content begins. */
  bodies: ReadonlySet<string>
}

const set = (words: string): ReadonlySet<string> => new Set(words.split(' '))

const JS: Omit<Grammar, 'parser'> = {
  names: {
    FunctionDeclaration: ['function', 'VariableDefinition'],
    ClassDeclaration: ['class', 'VariableDefinition'],
    MethodDeclaration: ['function', 'PropertyDefinition', 'PrivatePropertyDefinition'],
    InterfaceDeclaration: ['type', 'TypeDefinition'],
    TypeAliasDeclaration: ['type', 'TypeDefinition'],
    EnumDeclaration: ['type', 'TypeDefinition'],
    VariableDeclaration: ['const', 'VariableDefinition']
  },
  into: set('ExportDeclaration ClassBody NamespaceDeclaration AmbientDeclaration'),
  bodies: set('Block ClassBody ObjectType EnumBody')
}

const jsx = javascript.configure({ dialect: 'jsx' })
const ts = javascript.configure({ dialect: 'ts' })
const tsx = javascript.configure({ dialect: 'ts jsx' })

const PYTHON: Grammar = {
  parser: python,
  names: { FunctionDefinition: ['function', 'VariableName'], ClassDefinition: ['class', 'VariableName'], AssignStatement: ['const', 'VariableName'] },
  into: set('DecoratedStatement Body IfStatement TryStatement'),
  bodies: set('Body')
}

const GO: Grammar = {
  parser: go,
  names: { FunctionDecl: ['function', 'DefName'], MethodDecl: ['function', 'FieldName'], TypeSpec: ['type', 'DefName'], ConstSpec: ['const', 'DefName'], VarSpec: ['const', 'DefName'] },
  into: set('TypeDecl ConstDecl VarDecl SpecList'),
  bodies: set('Block StructBody InterfaceBody')
}

const RUST: Grammar = {
  parser: rust,
  names: {
    FunctionItem: ['function', 'BoundIdentifier'], StructItem: ['class', 'TypeIdentifier'], EnumItem: ['type', 'TypeIdentifier'], TraitItem: ['type', 'TypeIdentifier'],
    TypeItem: ['type', 'TypeIdentifier'], ConstItem: ['const', 'BoundIdentifier'], StaticItem: ['const', 'BoundIdentifier'], MacroDefinition: ['function', 'BoundIdentifier', 'Identifier']
  },
  into: set('ImplItem DeclarationList ModItem AttributeItem'),
  bodies: set('Block FieldDeclarationList EnumVariantList DeclarationList')
}

const JAVA: Grammar = {
  parser: java,
  names: {
    ClassDeclaration: ['class', 'Definition'], InterfaceDeclaration: ['type', 'Definition'], EnumDeclaration: ['type', 'Definition'],
    MethodDeclaration: ['function', 'Definition'], ConstructorDeclaration: ['function', 'Definition']
  },
  into: set('ClassBody InterfaceBody EnumBody EnumBodyDeclarations'),
  bodies: set('Block ClassBody InterfaceBody EnumBody ConstructorBody')
}

const CPP: Grammar = {
  parser: cpp,
  names: {
    FunctionDefinition: ['function', 'ScopedIdentifier', 'Identifier', 'FieldIdentifier'], ClassSpecifier: ['class', 'TypeIdentifier'], StructSpecifier: ['class', 'TypeIdentifier'],
    EnumSpecifier: ['type', 'TypeIdentifier'], AliasDeclaration: ['type', 'TypeIdentifier']
  },
  into: set('NamespaceDefinition CompoundStatement TemplateDeclaration FieldDeclarationList LinkageSpecification DeclarationList TypeDefinition'),
  bodies: set('CompoundStatement FieldDeclarationList EnumeratorList')
}

const PHP: Grammar = {
  parser: php,
  names: {
    FunctionDefinition: ['function', 'Name'], ClassDeclaration: ['class', 'Name'], InterfaceDeclaration: ['type', 'Name'], TraitDeclaration: ['class', 'Name'],
    EnumDeclaration: ['type', 'Name'], MethodDeclaration: ['function', 'Name']
  },
  into: set('DeclarationList NamespaceDefinition Block'),
  bodies: set('Block DeclarationList')
}

const LANGUAGES: [endings: string, id: LanguageId, grammar: Grammar | null][] = [
  ['js jsx mjs cjs', 'js', { parser: jsx, ...JS }],
  ['ts mts cts', 'js', { parser: ts, ...JS }],
  ['tsx', 'js', { parser: tsx, ...JS }],
  ['py pyi', 'python', PYTHON],
  ['go', 'go', GO],
  ['rs', 'rust', RUST],
  ['java', 'java', JAVA],
  ['c h cc hh cpp hpp cxx hxx ino', 'c', CPP],
  ['php', 'php', PHP],
  // No parser: their declarations are found line by line.
  ['cs kt kts swift rb dart scala lua gd ex exs vue svelte', 'other', null],
  ['md mdx', 'markdown', null]
]

export interface Language {
  id: LanguageId
  grammar: Grammar | null
}

const byEnding = new Map(LANGUAGES.flatMap(([endings, id, grammar]) => endings.split(' ').map((ending) => [ending, { id, grammar }] as const)))

/** The language of a file by the end of its name; null: not one whose content the index knows. */
export const languageOf = (path: string): Language | null => byEnding.get(path.slice(path.lastIndexOf('.') + 1).toLowerCase()) ?? null
