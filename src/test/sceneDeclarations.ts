import { readFileSync } from 'node:fs'
import type { Node } from 'typescript/ast'
import { isFunctionDeclaration, isVariableDeclaration } from 'typescript/ast/is'
import { API, JsxEmit, ScriptTarget } from 'typescript/sync'

export const sceneSource = readFileSync('src/components/Scene.tsx', 'utf8')

/**
 * JavaScript for the named functions and variables declared in Scene.tsx, so a
 * test can run the production code without loading Scene's WebGL/auth/room graph.
 */
export function compileSceneDeclarations(...names: string[]): string {
  const api = new API()
  try {
    const { sourceFile } = api.createSourceFile('Scene.tsx', sceneSource)
    const found = new Map<string, string[]>(names.map((name) => [name, []]))
    const collect = (node: Node) => {
      if (isFunctionDeclaration(node)) {
        found.get(node.name?.text ?? '')?.push(node.getText(sourceFile))
      } else if (isVariableDeclaration(node)) {
        found.get(node.name.getText(sourceFile))?.push(`const ${node.getText(sourceFile)}`)
      }
      node.forEachChild(collect)
    }
    collect(sourceFile)
    const declarations = [...found].map(([name, texts]) => {
      if (texts.length !== 1) {
        throw new Error(`Expected one Scene.tsx declaration named ${name}, found ${texts.length}`)
      }
      return texts[0]
    })
    return api.transpileModule(declarations.join('\n'), {
      fileName: 'Scene.tsx',
      compilerOptions: { jsx: JsxEmit.React, target: ScriptTarget.ES2020 },
    }).outputText
  } finally {
    api.close()
  }
}
