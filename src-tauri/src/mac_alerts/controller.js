// The desktop app supplies only a typed request. The LaunchAgent receives
// preferences() alone and cannot install itself or restart the Dock.
function task(path, args) {
  const job = $.NSTask.alloc.init;
  const pipe = $.NSPipe.pipe;
  job.launchPath = path;
  job.arguments = args;
  job.standardOutput = pipe;
  job.standardError = $.NSFileHandle.fileHandleWithNullDevice;
  job.launch;
  const data = pipe.fileHandleForReading.readDataToEndOfFile;
  job.waitUntilExit;
  return {
    ok: job.terminationStatus === 0,
    output: ObjC.unwrap(
      $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding),
    ).trim(),
  };
}

function controller(
  request,
  home = ObjC.unwrap($.NSHomeDirectory()),
  runTask = task,
  suites = null,
) {
  const model = task("/usr/sbin/sysctl", ["-n", "hw.model"]).output;
  if (!model || (request.model && model !== request.model))
    throw Error("model");
  const version = task("/usr/bin/sw_vers", ["-productVersion"]).output;
  const uid = task("/usr/bin/id", ["-u"]).output;
  if (!version || !/^[1-9][0-9]*$/.test(uid)) throw Error("session");
  const gui = "gui/" + uid;
  const label = "com.ssothub.desktop.update-alerts";
  const directory = home + "/Library/LaunchAgents";
  const path = directory + "/" + label + ".plist";
  const files = $.NSFileManager.defaultManager;
  const launchctl = (...args) => runTask("/bin/launchctl", args).ok;
  const loaded = () => launchctl("print", gui + "/" + label);
  const program = [
    "/usr/bin/osascript",
    "-l",
    "JavaScript",
    "-e",
    'ObjC.import("Foundation");\n(' +
      preferences.toString() +
      ')("hide", false, ' +
      JSON.stringify(suites) +
      ");",
  ];
  function agentState() {
    const running = loaded();
    if (!files.fileExistsAtPath(path)) return running ? "conflict" : "off";
    const plist = ObjC.deepUnwrap(
      $.NSDictionary.dictionaryWithContentsOfFile(path),
    );
    if (
      !plist ||
      plist.Label !== label ||
      plist.SSOTManaged !== 1 ||
      !Array.isArray(plist.ProgramArguments) ||
      plist.ProgramArguments.slice(0, 4).join(" ") !==
        program.slice(0, 4).join(" ")
    )
      return "conflict";
    return running ? "on" : "pending";
  }
  function setAgent(enabled, state) {
    if (enabled) {
      if (state === "on") return;
      if (state === "off") {
        if (
          !files.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(
            directory,
            true,
            $({}),
            Ref(),
          )
        )
          throw Error("agent");
      }
      // Regenerate the job from bundled source before bootstrapping it.
      const plist = $({
        Label: label,
        SSOTManaged: 1,
        ProgramArguments: program,
        RunAtLoad: true,
        StartInterval: 900,
      });
      if (!plist.writeToFileAtomically(path, true)) throw Error("agent");
      // Without a GUI session the user's next login loads the file.
      if (
        launchctl("print", gui) &&
        !launchctl("bootstrap", gui, path) &&
        !loaded()
      )
        throw Error("agent");
    } else if (state !== "off") {
      if (state === "on") {
        if (!launchctl("bootout", gui + "/" + label)) throw Error("agent");
        for (let attempt = 0; attempt < 10 && loaded(); attempt++)
          $.NSThread.sleepForTimeInterval(0.1);
        if (loaded()) throw Error("agent");
      }
      if (!files.removeItemAtPathError(path, Ref())) throw Error("agent");
    }
  }
  const inspect = () => ({
    model,
    version,
    agent: agentState(),
    ...automaticPolicy(runTask),
    ...preferences("read", false, suites),
  });
  const before = inspect();
  if (!request.change) return before;
  const { expected, action, resetLegacy, refreshDock } = request.change;
  if (Object.keys(before).some((key) => before[key] !== expected[key]))
    throw Error("stale");
  if (action === "enable" || action === "disable") {
    const enabled = action === "enable";
    setAutomatic(enabled, uid, runTask);
    const current = inspect();
    if (current.download !== enabled || current.install !== enabled)
      throw Error("verify");
    return current;
  }
  if (before.agent === "conflict") throw Error("conflict");
  const restore = action === "restore";
  const watch = action === "watch";
  if (!restore && before.unknown) throw Error("format");
  if (!watch) setAgent(false, before.agent);
  preferences(restore ? "restore" : "hide", resetLegacy, suites);
  if (watch) setAgent(true, before.agent);
  const after = inspect();
  if (
    (restore
      ? after.deferred !== 0 || (resetLegacy && after.legacy)
      : after.deferred !== 2 || after.badge || after.unknown) ||
    (watch ? !["on", "pending"].includes(after.agent) : after.agent !== "off")
  )
    throw Error("verify");
  if (refreshDock && !runTask("/usr/bin/pkill", ["-x", "-U", uid, "Dock"]).ok)
    throw Error("dock");
  return after;
}
