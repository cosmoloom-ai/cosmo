/** Logos of languages and tools, from Simple Icons (CC0): those only files have, and those diagrams have, too. */
const files: Record<string, string> = import.meta.glob<string>([
  '../../../../resources/assets/files/*.svg',
  '../../../../resources/assets/tech/{android,angular,ansible,apple,bun,c,claude,cloudflare,cplusplus,dart,deno,docker,dotnet,elixir,firebase,flutter,githubactions,gitlab,go,googlegemini,graphql,helm,html5,javascript,jupyter,kotlin,kubernetes,netlify,nextdotjs,nginx,nodedotjs,openjdk,php,python,react,ruby,rust,scala,sqlite,supabase,svelte,swift,tailwindcss,terraform,typescript,vercel,vite,vuedotjs}.svg'
], { eager: true, query: '?raw', import: 'default' })

/** The path of each, in a square of 24. */
export const LOGOS: ReadonlyMap<string, string> = new Map(Object.entries(files).map(([file, svg]) => [/([^/]+)\.svg$/.exec(file)![1]!, / d="([^"]+)"/.exec(svg)![1]!]))
