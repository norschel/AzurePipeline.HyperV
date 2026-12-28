const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const { EventEmitter } = require("node:events");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { test, after } = require("node:test");
const manifest = require("../HyperVServer/task.json");

const temp = mkdtempSync(join(tmpdir(), "hyperv-task-"));
after(() => rmSync(temp, { recursive: true, force: true }));
process.env.AGENT_TEMPDIRECTORY = temp;
process.env.INPUT_SSHPRIVATEKEY = "test-key\nsecond line";
const { scriptParameters, run } = require("../index.js");
const { PowerShellSSHClient } = require("../PowerShellSshClient.js");
const task = require("azure-pipelines-task-lib/task");
const names = "first VM, second";
const inputs = { Computername: "host", VMName: names, Action: "CreateSnapshot", SnapshotName: "before deploy" };
const read = name => inputs[name];

test("all actions in the Azure manifest map to core commands", () => {
  const commands = {
    StartVM: "startvm", ShutdownVM: "shutdownvm", TurnOffVM: "turnoffvm",
    CreateSnapshot: "createcheckpoint", RestoreSnapshot: "restorecheckpoint", RemoveSnapshot: "removecheckpoint",
  };
  const actions = manifest.inputs.find(input => input.name === "Action").options;
  for (const action of Object.keys(actions)) {
    const params = scriptParameters(name => name === "Action" ? action : read(name));
    assert.equal(params.Action, commands[action]);
    assert.equal(params.CheckpointName, action.endsWith("Snapshot") ? inputs.SnapshotName : undefined);
  }
});

test("supports aliases and preserves explicit zero values", () => {
  const values = { Hostname: "host", VMName: names, Command: "createcheckpoint", CheckpointName: "before deploy" };
  assert.deepEqual(scriptParameters(name => values[name]), scriptParameters(read));
  const startup = {
    StartVMStatusCheckType: "WaitingTime", StartVMWaitTimeBasedCheckInterval: "0",
    HyperV_StartVMAppHealthyHeartbeatTimeout: "15", HyperV_StartVMWaitingNumberOfStatusNotifications: "0",
    HyperV_PsModuleVersion: "1.1",
  };
  const settings = { ...inputs, Action: "StartVM", ...startup };
  assert.deepEqual(scriptParameters(name => settings[name]), {
    ComputerName: "host", Action: "startvm", VMName: names, ...startup,
  });
  const canonical = { ...inputs, Action: "StartVM", StartVMStatusCheckType: "WaitingTime",
    StartVMWaitTimeBasedCheckInterval: "0", StartVMAppHealthyHeartbeatTimeout: "15",
    StartVMWaitingNumberOfStatusNotifications: "0", HyperVPsModuleVersion: "1.1" };
  assert.deepEqual(scriptParameters(name => canonical[name]), scriptParameters(name => settings[name]));
});

test("rejects missing checkpoint names and invalid arguments", () => {
  for (const change of [{ SnapshotName: " " }, { Action: "Stop" }, { VMName: "-Confirm" },
    { Action: "StartVM", StartVMWaitTimeBasedCheckInterval: "-1" }]) {
    const values = { ...inputs, ...change };
    assert.throws(() => scriptParameters(name => values[name]));
  }
});

test("Windows passes separate arguments and propagates PowerShell failures", async t => {
  t.mock.method(task, "getInput", read);
  t.mock.method(childProcess, "spawn", (shell, args) => {
    assert.equal(shell, "powershell.exe");
    assert.deepEqual(args.slice(4), ["-ComputerName", "host", "-Action", "createcheckpoint",
      "-VMName", names, "-CheckpointName", "before deploy"]);
    const child = new EventEmitter();
    process.nextTick(() => child.emit("close", 7));
    return child;
  });
  await assert.rejects(run("win32"), /code 7/);
  await assert.rejects(run("linux"), /enable SSH mode/);
});

test("SSH uses the same parameters, host fallback and private key", async t => {
  const values = { ...inputs, SSHMode: "true", SSHUsername: "test", SSHTimeout: "42" };
  t.mock.method(task, "getInput", name => values[name]);
  const execute = t.mock.method(PowerShellSSHClient.prototype, "executeScript", function (script, params, timeout) {
    assert.deepEqual(this.config, { host: "host", port: 22, username: "test", privateKey: "test-key\nsecond line" });
    assert.deepEqual(params, scriptParameters(read));
    assert.equal(timeout, 42000);
  });
  await run("linux");
  assert.equal(execute.mock.callCount(), 1);
});

test("the packaged runner fails visibly without logging SSH secrets", () => {
  const entry = resolve(__dirname, "../HyperVServer", manifest.execution.Node24.target);
  const result = childProcess.spawnSync(process.execPath, [entry], {
    env: { ...process.env, AGENT_TEMPDIRECTORY: mkdtempSync(join(temp, "agent-")),
      INPUT_ACTION: "StartVM", INPUT_VMNAME: "vm", INPUT_COMPUTERNAME: "host", INPUT_SSHMODE: "true",
      INPUT_SSHPORT: "invalid", INPUT_SSHPASSWORD: "test-password", INPUT_SSHPRIVATEKEY: "secret-key\nsecret-body" },
    encoding: "utf8",
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /task.complete result=Failed;.*SSHPort/);
  assert.doesNotMatch(result.stdout + result.stderr, /test-password|secret-key|secret-body/);
});

const script = resolve(__dirname, "../HyperVServer/HyperVServer.ps1");

class MockSSH extends EventEmitter {
  failure;
  commands = [];
  uploads = [];
  ended = false;
  destroyed = false;
  sftpEnded = false;
  input = "";
  constructor(failure) {
    super();
    this.failure = failure;
  }
  connect() { this.emit("ready"); }
  end() { this.ended = true; }
  destroy() { this.destroyed = true; this.emit("close"); }
  sftp(callback) {
    if (this.failure === "sftp")
      return callback(new Error("SFTP unavailable"));
    callback(null, {
      fastPut: (local, remote, done) => {
        this.uploads.push(local);
        if (this.failure === "stalled-upload")
          return;
        assert.ok(remote.startsWith("C:\\Temp Folder\\"));
        done(this.failure === "upload" ? new Error("upload failed") : null);
      },
      end: () => { this.sftpEnded = true; },
    });
  }
  exec(command, callback) {
    const code = Buffer.from(command.split(" ").pop(), "base64").toString("utf16le");
    this.commands.push(code);
    const stream = Object.assign(new EventEmitter(), {
      stderr: new EventEmitter(),
      end: (data) => { this.input = data; },
    });
    callback(null, stream);
    if (code.includes("New-Item"))
      stream.emit("data", Buffer.from("C:\\Temp Folder\r\n"));
    if (code.includes("ReadLine") && this.failure === "disconnect")
      return this.emit("close");
    if (code.includes("ReadLine") && this.failure === "stalled-command")
      return;
    stream.emit("close", code.includes("ReadLine") && this.failure === "exit" ? 7 : 0);
  }
}

test("SSH uploads both scripts, sends parameters as data and finishes cleanup", async () => {
  const connection = new MockSSH();
  const client = new PowerShellSSHClient({}, "pwsh", connection);
  await client.executeScript(script, scriptParameters(read), 5000);
  assert.deepEqual(connection.uploads, [script, resolve(__dirname, "../HyperVServer/Logging.ps1")]);
  assert.deepEqual(JSON.parse(connection.input, (key, value) => key ? Buffer.from(value, "base64").toString() : value), scriptParameters(read));
  assert.ok(connection.commands.every(code => !code.includes(names)));
  assert.match(connection.commands[2], /Remove-Item/);
  assert.ok(connection.ended && connection.sftpEnded);
});

test("PowerShell receives distinct timestamp names and Unicode literally over SSH stdin", async () => {
  const connection = new MockSSH();
  const client = new PowerShellSSHClient({}, "pwsh", connection);
  const parameters = {
    VMName: "2026-12-27T18:05:46.123Z", CheckpointName: "2026-12-27T18:05:46.998Z",
    ComputerName: "höst", Action: "createcheckpoint",
  };
  await client.executeScript(script, parameters, 5000);
  // Exercise the real decoder, substituting a harmless echo for the Hyper-V script.
  const decoder = connection.commands[1].replace("& (Join-Path $dir 'HyperVServer.ps1') @parameters", "$parameters | ConvertTo-Json -Compress");
  const result = childProcess.spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-EncodedCommand",
    Buffer.from(decoder, "utf16le").toString("base64")], { input: connection.input, encoding: "utf8", timeout: 15000 });
  assert.equal(result.status, 0, result.error?.message || result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), parameters);
});

for (const failure of ["stalled-upload", "stalled-command"]) {
  test(`SSH aborts a ${failure} at the overall deadline`, async () => {
    const connection = new MockSSH(failure);
    const client = new PowerShellSSHClient({}, "pwsh", connection);
    await assert.rejects(client.executeScript(script, scriptParameters(read), 20), /timed out/);
    assert.ok(connection.destroyed && connection.ended);
  });
}

for (const [failure, expected] of [
  ["sftp", /SFTP unavailable/], ["upload", /upload failed/],
  ["exit", /code 7/], ["disconnect", /closed unexpectedly/],
]) {
  test(`SSH closes after ${failure} failure`, async () => {
    const connection = new MockSSH(failure);
    const client = new PowerShellSSHClient({}, "pwsh", connection);
    await assert.rejects(client.executeScript(script, scriptParameters(read), 5000), expected);
    if (failure !== "disconnect")
      assert.match(connection.commands.at(-1), /Remove-Item/);
    assert.ok(connection.ended);
  });
}
