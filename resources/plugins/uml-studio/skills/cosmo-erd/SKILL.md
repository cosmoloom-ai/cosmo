---
name: cosmo-erd
description: Design a relational database schema as an editable ER diagram, mark personal, secret and auth columns, and optionally write SQL migrations. Use when the user asks for a database design, data model, ER diagram, tables and relations, or to diagram an existing schema or ORM models.
references: diagram-format
metadata:
  short-description: model or draw database tables
---

# cosmo-erd

Output: an ER diagram (kind `erd`) — `diagrams/<area>-erd.cosmo.json`, or the Plan's
`.cosmo/diagrams/data-model.json` when that exists — and, when asked for documents,
`docs/data-model.md`. Read `references/diagram-format.md`.

## Steps

1. Read `.cosmo/intent.md`, `.cosmo/requirements.json`, `docs/architecture.md` (which database?),
   `docs/standards.md` (GDPR/KVKK, PCI DSS), `docs/security.md`, existing class diagrams and, if
   code exists, the schema sources: migrations, ORM models (Prisma, TypeORM, Sequelize,
   SQLAlchemy, Django, Diesel, SeaORM, GORM, Ecto…), `*.sql`. **If a real schema exists, mirror it
   exactly** and list those files in `meta.sources`.
2. One `entity` per table: `id` and `label` = the table name. `data.columns`: every column with
   `type` in the database's dialect (PostgreSQL by default: `uuid`, `text`, `varchar(255)`,
   `integer`, `bigint`, `numeric(12,2)`, `boolean`, `timestamptz`, `jsonb`), `pk`, `nullable`,
   `unique`, `default` where relevant, `fk` as `<table>.<column>`.
3. One `relationship` edge per foreign key, from the referencing table to the referenced one, with
   cardinalities (`sourceCardinality` `*` or `0..1` / `1`, `targetCardinality` `1`, or `0..1` for a
   nullable key), labelled with the key column.
4. Normalise to 3NF unless a requirement justifies otherwise (say so). Add `created_at` /
   `updated_at`, sensible unique constraints, soft delete only when required.
5. **Sensitive data**, in `data.security` on each table that holds it: personal data with the
   columns (`"Personal data: email, phone, address"`), special categories (health, biometric…),
   secrets and auth material (`"Secret: password_hash (Argon2id)"` — never plain passwords or
   tokens; propose hashing or encryption when the schema stores them in clear), payment data
   (`"PCI: provider reference only, no card numbers"`), and controls (column encryption,
   row-level security, retention). Add `data.standards` with clauses from `docs/standards.md`.
6. When documents were asked for, write `docs/data-model.md`: table purposes, indexes worth adding
   (with the query they serve), requirement ids per table, and a personal and sensitive data table
   (table · columns · category · purpose / legal basis · retention · protection).
7. **Migrations only when the user asks**, in the project's existing migration tool and folder.
8. Report with `cosmo done`, including sensitive columns found without protection.

## Updating

Merge into the existing file: keep ids and positions, add or remove columns to match the current
schema, and name destructive changes (dropped columns) in your report. When the schema exists in
code, set `data.code` on each entity to the files that define it.
