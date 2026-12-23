import { expect, it } from 'vitest'
import { find, get, GROUPS, TECH } from '../../src/core/tech'

it('every logo is in exactly one group and has a colour', () => {
  const grouped = GROUPS.flatMap(([, slugs]) => slugs)
  expect([...grouped].sort()).toEqual(TECH.map(([slug]) => slug).sort())
  for (const [slug, title, color] of TECH) {
    expect(color, slug).toMatch(/^[0-9A-F]{6}$/)
    expect(get(slug)).toEqual([title, color])
  }
  expect(GROUPS.map(([group]) => group)).not.toContain('database')
  expect(get('nope')).toBeNull()
})

it('a name finds its logo by slug or title', () => {
  // What the picker writes.
  for (const [slug, title] of TECH) expect(find(title), title).toBe(slug)
  const named = {
    Java: 'openjdk',
    aws: 'aws',
    MongoDB: 'mongodb',
    C: 'c',
    'C++': 'cplusplus',
    'Node.js': 'nodedotjs',
    '.NET / C#': 'dotnet',
    'scikit-learn': 'scikitlearn',
    'Amazon DynamoDB': 'amazondynamodb',
    'Azure Cosmos DB': 'azurecosmosdb',
    'Google BigQuery': 'googlebigquery',
    'my own service': null
  }
  for (const [name, slug] of Object.entries(named)) expect(find(name), name).toBe(slug)
})
