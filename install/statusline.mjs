export function configureStatusLine(settings, agc, uninstall = false) {
  const report = `'${agc.replaceAll("'", "'\\''")}' statusline`
  const prefix = `${report} --pipe | (\n`
  const line = settings.statusLine
  if (line === undefined) {
    if (uninstall) return false
    settings.statusLine = { type: 'command', command: report }
    return true
  }
  if (line?.type !== 'command' || typeof line.command !== 'string' || !line.command.trim()) return false
  if (uninstall) {
    if (line.command === report) delete settings.statusLine
    else if (line.command.startsWith(prefix) && line.command.endsWith('\n)')) line.command = line.command.slice(prefix.length, -2)
    else return false
    return true
  }
  if (line.command.startsWith(report)) return false
  line.command = `${prefix}${line.command}\n)`
  return true
}
