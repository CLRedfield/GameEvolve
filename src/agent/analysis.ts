import ts from 'typescript'

export function syntaxProblem(path: string, source: string) {
  if (!/\.(?:m?js|ts|json)$/i.test(path) || /\.d\.ts$/i.test(path)) return
  const result = analyze(path, source.replace(/^\uFEFF/, ''))
  const first = result.syntax?.[0]
  return first ? (first.line ? '第 ' + first.line + ' 行：' : '') + first.message : result.error
}

// Syntax-only inspection: no tsconfig, resolution, filesystem access or project plugins.
// Return locations and direct import specifiers, never claim a successful project build.
export function analyze(path: string, source: string) {
  const lines = source.split('\n').length
  if (/\.json$/i.test(path)) {
    try {
      const data = JSON.parse(source)
      return {
        path,
        lines,
        valid: true,
        keys: data && typeof data === 'object' ? Object.keys(data).slice(0, 32) : [],
      }
    } catch {
      return { path, lines, valid: false, error: 'JSON 语法无效' }
    }
  }
  if (!/\.(m?js|ts)$/i.test(path)) return { path, lines, limit: '该文件类型没有语法检查器。' }
  const diagnostic =
    ts.transpileModule(source, {
      fileName: path,
      compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
      reportDiagnostics: true,
    }).diagnostics ?? []
  const syntax = diagnostic
    .filter((d) => d.category === ts.DiagnosticCategory.Error)
    .slice(0, 8)
    .map((d) => ({
      line:
        d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start).line + 1 : undefined,
      message: ts.flattenDiagnosticMessageText(d.messageText, ' ').slice(0, 250),
    }))
  const imports = ts
    .preProcessFile(source, true, true)
    .importedFiles.slice(0, 32)
    .map((i) => i.fileName.slice(0, 180))
  return { path, lines, imports, syntax, limit: '仅检查语法，不解析依赖、不检查类型、不执行构建' }
}
