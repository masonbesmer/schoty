// The theme chosen on this device, on <html> before the first paint (R01-3): the boot screen is painted long before the
// app's script has run, and would follow the system instead. A file of its own because the Content-Security-Policy refuses
// inline scripts. The key and the two values are `applyTheme`'s and `readPreference`'s in src/prefs.ts: keep them in step.
try {
  const theme = localStorage.getItem("schoty:theme");
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
} catch { /* Storage is optional: the system's theme stands. */ }
