// wordCalendarMonth.js
// The word calendar locked to the month view (no switching to the year view).
// Shares code and settings with wordCalendar.js.
//
// Usage (in a js-engine block):
//   const script = "Scripts/wordCalendarMonth.js";
//   const ctx = await engine.internal.getContextForMarkdownCallingJSFile(context.file?.path ?? "", script);
//   return (await engine.internal.executeFile(script, { component, container, context: ctx })).result;
//
// Pass contextOverrides: { wcalSettings: false } to hide the settings panel.

const calendar = "Scripts/wordCalendar.js";
const ctx = await engine.internal.getContextForMarkdownCallingJSFile(context.file?.path ?? "", calendar);
const run = await engine.internal.executeFile(calendar, {
  component, container, context: ctx,
  // read by wordCalendar.js; wcalSettings is passed on from this script's caller
  contextOverrides: { wcalView: "month", wcalSettings: context.wcalSettings },
});
return run.result;
