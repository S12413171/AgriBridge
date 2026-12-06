import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript'

export async function importTypeScriptModule(path) {
  const source = readFileSync(resolve(process.cwd(), path), 'utf8')
  const javascript = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      isolatedModules: true,
    },
  }).outputText
  const encoded = Buffer.from(javascript).toString('base64')
  return import(`data:text/javascript;base64,${encoded}`)
}
