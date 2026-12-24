// System defaults are distinct from per-user reminders. Only these two
// fixed macOS keys may be written with administrator authorization.
function automaticPolicy(runTask) {
  const domain = "/Library/Preferences/com.apple.SoftwareUpdate";
  const read = (key) => {
    const result = runTask("/usr/bin/defaults", ["read", domain, key]);
    if (!result.ok || !["0", "1"].includes(result.output)) return null;
    return result.output === "1";
  };
  return {
    download: read("AutomaticDownload"),
    install: read("AutomaticallyInstallMacOSUpdates"),
  };
}

function setAutomatic(enabled, uid, runTask) {
  if (runTask("/usr/bin/stat", ["-f", "%u", "/dev/console"]).output !== uid)
    throw Error("login");
  const write =
    "/usr/bin/defaults write /Library/Preferences/com.apple.SoftwareUpdate ";
  const download =
    write + "AutomaticDownload -bool " + (enabled ? "true" : "false");
  const install =
    write +
    "AutomaticallyInstallMacOSUpdates -bool " +
    (enabled ? "true" : "false");
  const command = enabled
    ? download + " && " + install
    : install + " && " + download;
  const prompt =
    "SSOT Hub 请求" +
    (enabled ? "开启" : "关闭") +
    "此 Mac 的 macOS 自动下载和自动安装。";
  const script = [
    "try",
    'do shell script "' +
      command +
      '" with prompt "' +
      prompt +
      '" with administrator privileges',
    'return "ok"',
    "on error errText number errNo",
    "return errNo as string",
    "end try",
  ].join("\n");
  const args = ["/usr/bin/osascript", "-e", script];
  const result =
    runTask("/bin/launchctl", ["managername"]).output === "Aqua"
      ? runTask(args[0], args.slice(1)).output
      : desktopAuthorization(uid, args, runTask);
  if (result !== "ok") throw Error("authorization");
}

// SSH is a non-graphical session. Present the standard macOS authorization
// prompt on the target user's own desktop via a temporary, one-shot job.
// The only output is "ok" or an AppleScript error number.
function desktopAuthorization(uid, args, runTask) {
  const files = $.NSFileManager.defaultManager;
  const dir = runTask("/usr/bin/mktemp", ["-d"]);
  if (!dir.ok || !dir.output.startsWith("/")) throw Error("session");
  const path = dir.output + "/request.plist";
  const output = dir.output + "/result";
  const label =
    "com.ssothub.desktop.request." +
    ObjC.unwrap($.NSUUID.UUID.UUIDString).replace(/-/g, "");
  const gui = "gui/" + uid;
  const job = $({
    Label: label,
    ProgramArguments: args,
    RunAtLoad: true,
    StandardOutPath: output,
  });
  let loaded = false;
  try {
    if (!job.writeToFileAtomically(path, true)) throw Error("session");
    loaded = runTask("/bin/launchctl", ["bootstrap", gui, path]).ok;
    if (!loaded) throw Error("login");
    const deadline = Date.now() + 100000;
    while (Date.now() < deadline) {
      $.NSThread.sleepForTimeInterval(0.5);
      if (!files.fileExistsAtPath(output)) continue;
      const data = files.contentsAtPath(output);
      const result = ObjC.unwrap(
        $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding),
      );
      if (result && result.trim()) return result.trim();
    }
    throw Error("authorization");
  } finally {
    if (loaded) runTask("/bin/launchctl", ["bootout", gui + "/" + label]);
    files.removeItemAtPathError(dir.output, Ref());
  }
}
