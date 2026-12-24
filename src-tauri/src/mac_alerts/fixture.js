// Executed by the macOS Rust tests using temporary preference suites only.
function run() {
  const suites = ["updates", "settings", "container"].map(
    (key) => sandbox + "/" + key,
  );
  const open = (i) => $.NSUserDefaults.alloc.initWithSuiteName(suites[i]);
  const attention = "AttentionPrefBundleIDs";
  const original = open(1);
  original.setObjectForKey(
    $({
      "com.apple.preferences.softwareupdate": 1,
      "com.apple.Software-Update-Settings.extension": 1,
      unrelated: 3,
    }),
    attention,
  );
  original.synchronize;
  const container = open(2);
  container.setObjectForKey($("0"), attention);
  container.synchronize;
  const updates = open(0);
  updates.setObjectForKey($(true), "AutomaticDownload");
  updates.setObjectForKey($(false), "AutomaticallyInstallMacOSUpdates");
  updates.synchronize;
  const read = () => preferences("read", false, suites);
  const check = (ok, what) => {
    if (!ok) throw Error(what);
  };
  const before = read();
  check(
    before.deferred === 0 && before.badge && before.legacy,
    "initial state",
  );
  preferences("hide", false, suites);
  const hidden = read();
  check(hidden.deferred === 2 && !hidden.badge && hidden.legacy, "hide");
  check(
    ObjC.deepUnwrap(open(1).objectForKey(attention)).unrelated === 3,
    "other badge",
  );
  preferences("restore", false, suites);
  check(read().deferred === 0 && read().legacy, "restore");
  preferences("restore", true, suites);
  check(!read().legacy, "legacy opt-in");
  check(
    open(0).boolForKey("AutomaticDownload") &&
      !open(0).boolForKey("AutomaticallyInstallMacOSUpdates"),
    "automatic policies",
  );
  // Use an isolated home and emulate launchd, then run the actual generated
  // script against the same disposable suites in a second JXA process.
  let loaded = false;
  let loggedIn = false;
  let enabled = true;
  const mockJob = (path, args) => {
    if (path === "/usr/bin/defaults")
      return { ok: true, output: enabled ? "1" : "0" };
    if (path === "/usr/bin/stat") return task("/usr/bin/id", ["-u"]);
    if (path === "/usr/bin/osascript") {
      const script = args[1];
      check(script.includes("with administrator privileges"), "authorization");
      check(
        !script.includes("ConfigDataInstall") &&
          !script.includes("CriticalUpdateInstall"),
        "security policy",
      );
      enabled = script.includes("AutomaticDownload -bool true");
      check(
        script.includes("AutomaticallyInstallMacOSUpdates -bool " + enabled),
        "install",
      );
      return { ok: true, output: "ok" };
    }
    check(path === "/bin/launchctl", "unexpected command");
    if (args[0] === "managername") return { output: "Aqua" };
    if (args[0] === "print")
      return { ok: args[1].split("/").length === 2 ? loggedIn : loaded };
    loaded = args[0] === "bootstrap";
    return { ok: true };
  };
  const apply = (change) => controller({ change }, sandbox, mockJob, suites);
  const pending = apply({ expected: apply(null), action: "watch" });
  check(pending.agent === "pending", "pending");
  const file =
    sandbox + "/Library/LaunchAgents/com.ssothub.desktop.update-alerts.plist";
  const job = ObjC.deepUnwrap(
    $.NSDictionary.dictionaryWithContentsOfFile(file),
  );
  check(job.StartInterval === 900 && job.RunAtLoad, "schedule");
  loggedIn = true;
  const on = apply({ expected: pending, action: "watch" });
  check(on.agent === "on" && on.deferred === 2, "loaded");
  const disabled = apply({ expected: on, action: "disable" });
  check(
    disabled.download === false &&
      disabled.install === false &&
      disabled.deferred === 2 &&
      loaded,
    "disable only automatic updates",
  );
  const resumed = apply({ expected: disabled, action: "enable" });
  check(
    resumed.download && resumed.install && resumed.deferred === 2 && loaded,
    "enable automatic updates",
  );
  let rejected = false;
  try {
    apply({ expected: pending, action: "restore" });
  } catch (e) {
    rejected = e.message === "stale";
  }
  check(rejected && loaded, "stale action");
  preferences("restore", false, suites);
  const [binary, ...args] = job.ProgramArguments;
  check(task(binary, args).ok && read().deferred === 2, "run job");
  const off = apply({ expected: apply(null), action: "restore" });
  check(off.agent === "off" && off.deferred === 0 && !loaded, "remove job");
  check(!$.NSFileManager.defaultManager.fileExistsAtPath(file), "removed");
  return "ok";
}
