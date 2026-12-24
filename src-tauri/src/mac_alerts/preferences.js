// JXA, also embedded in the optional per-user LaunchAgent. No system-wide defaults.
function preferences(mode, resetLegacy, domains) {
  const home = ObjC.unwrap($.NSHomeDirectory());
  const settings = "com.apple.systempreferences";
  const container =
    home +
    "/Library/Containers/" +
    settings +
    "/Data/Library/Preferences/" +
    settings;
  const names = domains || [
    "com.apple.SoftwareUpdate",
    settings,
    ...($.NSFileManager.defaultManager.fileExistsAtPath(container + ".plist")
      ? [container]
      : []),
  ];
  const open = (name) => $.NSUserDefaults.alloc.initWithSuiteName(name);
  const sync = (store) => {
    if (!store.synchronize) throw Error("preferences");
  };
  const updates = open(names[0]);
  const now = Date.now();
  const future = Date.UTC(2099, 0, 1);
  const keys = ["UserNotificationDate", "MajorOSUserNotificationDate"];
  const dates = keys.map((key) => {
    const value = updates.objectForKey(key);
    if (value.isNil()) return null;
    if (!value.isKindOfClass($.NSDate)) throw Error("format");
    return ObjC.unwrap(value);
  });
  const attention = "AttentionPrefBundleIDs";
  const ids = [
    "com.apple.preferences.softwareupdate",
    "com.apple.Software-Update-Settings.extension",
    "com.apple.SoftwareUpdate",
  ];
  let legacy = false;
  let badge = false;
  let unknown = false;
  for (const name of names.slice(1)) {
    const store = open(name);
    const value = store.objectForKey(attention);
    if (value.isNil()) continue;
    if (!value.isKindOfClass($.NSDictionary)) {
      if (["0", 0].includes(ObjC.unwrap(value))) {
        legacy = true;
        if (mode === "restore" && resetLegacy) {
          store.removeObjectForKey(attention);
          sync(store);
        }
      } else unknown = true;
      continue;
    }
    const matched = ids.filter((id) => !value.objectForKey(id).isNil());
    if (!matched.length) continue;
    badge = true;
    if (mode === "hide") {
      // Preserve all unrelated entries and their original property list types.
      const next = value.mutableCopy;
      for (const id of matched) next.removeObjectForKey(id);
      store.setObjectForKey(next, attention);
      sync(store);
    }
  }
  if (mode !== "read") {
    keys.forEach((key, i) => {
      if (mode === "hide" && !(dates[i] > now))
        updates.setObjectForKey(
          $.NSDate.dateWithTimeIntervalSince1970(future / 1000),
          key,
        );
      if (mode === "restore" && dates[i] > now) updates.removeObjectForKey(key);
    });
    sync(updates);
  }
  return {
    regular: dates[0] ? dates[0].toISOString() : null,
    major: dates[1] ? dates[1].toISOString() : null,
    deferred: dates.filter((d) => d > now).length,
    badge,
    legacy,
    unknown,
  };
}
