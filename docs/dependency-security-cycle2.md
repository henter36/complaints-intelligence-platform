# Dependency security — cycle 2

GitHub CI for #85 blocked the release with critical Next.js advisories and high
findings in the existing dependency graph. This branch deliberately starts from
main and changes dependency resolution, not analytics, data, migrations, or
security gate thresholds. No automatic forced audit fix or ExcelJS downgrade.

- Next.js and its ESLint config move together to a patched 16.x line. Sharp,
  Zod and fast-xml-parser move within their existing major lines.
- OpenAI SDK 6.x supports the project's Zod 4 peer range. Existing structured
  Responses and Chat Completions paths are retained. The compatibility test
  uses an intercepted local fetch; no live API or real complaint data.
- ExcelJS 4.4 remains installed. Its unzipper dependency is replaced with
  0.12.5. Archiver returns to the 5.x API that ExcelJS declares (5.3.2);
  its previous 8.x override broke the streaming writer. Both buffered and
  streaming Excel tests must pass. ExcelJS stays external in Next.js so
  unzipper’s unused optional S3 adapter is not eagerly bundled.
- Targeted overrides update brace-expansion, source-map-js, semver, ws,
  cross-spawn, js-yaml and parse5.
- Test tooling moves to Vitest 4, coverage 4, compatible Vite 7 and jsdom 27
  to address critical and high findings in the full dependency audit.
  Node.js 24 remains the release-check/CI requirement; the package engine
  floor now reflects the tooling's Node 22.12 minimum.
- Prisma CLI/client remain on 6.x, with a scoped Prisma config override for
  deepmerge-ts 8.0.3 and effect 3.22.1. npm can classify Prisma's optional peer
  paths as devOptional; the vulnerabilities are patched rather than hidden.
  The CLI config imports the same deepmerge function, and schema generation,
  migration and startup tests are mandatory for compatibility.

Run clean npm ci, schema validation/generation and fresh DB migrations,
typecheck, lint, tests, build and standalone smoke before accepting this
dependency update. Runtime high audit remains blocking. Full audit remains
reported separately; reassess findings on each release and remove overrides
when upstream versions incorporate the fixes. Do not infer exploitability or
absence of compromise from dependency audit results alone.

Initial audit of the resulting lockfile: no runtime vulnerabilities, no high
or critical full-audit findings. Eight moderate development-only findings
remain in ESLint/TypeScript tooling (including its minimatch chain) and semver
6. Track those separately rather than forcing incompatible major upgrades.
