import { rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import ts from 'typescript'

const ENTRY = join(import.meta.dir, 'index.ts')
const UI_ENTRY = join(import.meta.dir, 'ui/index.tsx')

/** On import, zod puts a registry on the page for all copies of it. Nothing here uses that, and the library must not touch the page. */
const keepRegistryPrivate: Bun.BunPlugin = {
  name: 'private-zod-registry',
  setup: build => {
    build.onLoad({ filter: /[/\\]zod[/\\]v4[/\\]core[/\\]registries\.js$/u }, async ({ path }) => ({
      contents: (await Bun.file(path).text()).replace(/\(_a = globalThis\)[^;]+;\s*export const globalRegistry = [^;]+;/u, 'export const globalRegistry = registry();'),
      loader: 'js',
    }))
  },
}

const bundle = (outdir: string, entry: string, options: Partial<Bun.BuildConfig> = {}) => Bun.build({
  define: { Bun: 'undefined', process: 'undefined' },
  // Logs are for whoever runs a node. Warnings for the website go through `globalThis.console`, which this leaves alone.
  drop: ['console'],
  entrypoints: [entry],
  format: 'esm',
  minify: true,
  outdir,
  target: 'browser',
  ...options,
})

/** Writes only the declarations that the public ones lead to. */
const writeDeclarations = async (outdir: string) => {
  const {config} = ts.readConfigFile(join(import.meta.dir, 'tsconfig.json'), path => ts.sys.readFile(path))
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, import.meta.dir)
  const declarations = new Map<string, string>()
  ts.createProgram([ENTRY, UI_ENTRY], { ...options, declaration: true, emitDeclarationOnly: true, noEmit: false, outDir: outdir })
    .emit(undefined, (path, text) => { declarations.set(join(path), text) })

  const paths = new Set(['index', 'ui/index'].map(name => join(outdir, `browser/${name}.d.ts`)))
  for (const path of paths) {
    const text = declarations.get(path)
    if (text === undefined) throw new Error(`There are no declarations for ${path}`)
    const imports = /(?<=(?: from |\bimport\()["'])\.[^"']+(?=["'])/gu
    for (const [file] of text.matchAll(imports)) paths.add(join(dirname(path), `${file}.d.ts`))
    // Node's way to resolve modules, which some websites use, needs the extension
    await Bun.write(path, text.replace(imports, '$&.js'))
  }
}

/** Builds what `hydrabase/browser` and `hydrabase/browser/ui` export. Empties `outdir` first. */
export const buildBrowserLibrary = async (outdir: string): Promise<void> => {
  await rm(outdir, { force: true, recursive: true })
  await bundle(outdir, ENTRY, { plugins: [keepRegistryPrivate] })
  await bundle(outdir, UI_ENTRY, {
    define: { 'process.env.NODE_ENV': '"production"', VERSION: JSON.stringify(await Bun.file(join(import.meta.dir, '../../VERSION')).text()) },
    jsx: { development: false },
    naming: 'ui.js',
  })
  await writeDeclarations(join(outdir, 'types'))
}

if (import.meta.main) {
  const outdir = join(import.meta.dir, '../../dist/browser')
  await buildBrowserLibrary(outdir)
  for (const file of ['index.js', 'ui.js']) {
    const bytes = await Bun.file(join(outdir, file)).bytes()
    process.stdout.write(`dist/browser/${file}: ${bytes.length} bytes, ${Bun.gzipSync(bytes, { level: 9 }).length} with gzip\n`)
  }
}
