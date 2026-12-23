// The ⌘Q confirmation (docs/app.md, "Lifecycle"): quitting stops every stream, so it asks first when channels are
// running. Electron-free text; main shows it with dialog.showMessageBox.

export const QUIT_BUTTONS = ['Quit', 'Cancel'] as const;

export function quitPrompt(runningNames: string[]): { message: string; detail: string } {
  const n = runningNames.length;
  const names = n === 1 ? `“${runningNames[0]}” is` : `${n} channels are`;
  return {
    message: 'Quit Test Live?',
    detail: `${names} running. Quitting stops ${n === 1 ? 'it' : 'them'}, and players lose the stream.`,
  };
}
