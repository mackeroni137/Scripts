module.exports = async function createNewFilePrompt(newFilePrompt, newFileFolder, openNew = false, newFileTemplate = "default", skipUserPrompt = false) {
  const tp = app.plugins.plugins["templater-obsidian"].templater.current_functions_object;
  let fileName = "Untitled"
  if (!skipUserPrompt) {
    fileName = await tp.system.prompt(newFilePrompt);
  }
  if (fileName === "" || fileName === null) {
    return null
  }
  return await tp.file.create_new(tp.file.find_tfile(newFileTemplate), fileName, openNew, newFileFolder);
}