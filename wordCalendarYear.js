// wordCalendarYear.js
// The word calendar locked to the year view (month names don't open a month view).
// Shares code and settings with wordCalendar.js.
//
// Usage (in a js-engine block):
//   const script = "Scripts/wordCalendarYear.js";
//   const ctx = await engine.internal.getContextForMarkdownCallingJSFile(context.file?.path ?? "", script);
//   return (await engine.internal.executeFile(script, { component, container, context: ctx })).result;
//
// Pass contextOverrides: { wcalSettings: false } to hide the settings panel.

const calendar = "Scripts/wordCalendar.js";
const ctx = await engine.internal.getContextForMarkdownCallingJSFile(context.file?.path ?? "", calendar);
const run = await engine.internal.executeFile(calendar, {
  component, container, context: ctx,
  // read by wordCalendar.js; wcalSettings is passed on from this script's caller
  contextOverrides: { wcalView: "year", wcalSettings: context.wcalSettings },
});
return run.result;
