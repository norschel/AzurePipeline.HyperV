import { spawn } from "node:child_process";
import { join } from "node:path";
import { getInput, setResult, TaskResult } from "azure-pipelines-task-lib/task";
import { _vault } from "azure-pipelines-task-lib/internal";
import { PowerShellSSHClient } from "./PowerShellSshClient";

const shell = "powershell.exe";
const scriptPath = join(__dirname, "HyperVServer.ps1");

function integer(name: string, value: string, min = 0, max = 2147483647): number {
  const number = Number(value);
  if (!/^\d+$/.test(value) || number < min || number > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  return number;
}

export function scriptParameters(input = getInput): Record<string, string> {
  // Existing Azure Pipelines use Snapshot names for the core's Checkpoint actions.
  const action = (input("Action") || input("Command", true) || "").trim().toLowerCase()
    .replace(/^(create|restore|remove)snapshot$/, "$1checkpoint");
  if (!["startvm", "shutdownvm", "turnoffvm", "createcheckpoint", "restorecheckpoint", "removecheckpoint"].includes(action)) {
    throw new Error("Invalid Hyper-V action.");
  }

  const parameters: Record<string, string> = {
    ComputerName: (input("Computername") || input("Hostname", true) || "").trim(),
    Action: action,
    VMName: (input("VMName", true) || "").trim(),
  };
  if (action.endsWith("checkpoint")) {
    const name = (input("SnapshotName") || input("CheckpointName") || "").trim();
    if (!name) throw new Error("SnapshotName is required for checkpoint actions.");
    parameters.CheckpointName = name;
  }

  const version = (input("HyperVPsModuleVersion") || input("HyperV_PsModuleVersion"))?.trim();
  if (version) parameters.HyperV_PsModuleVersion = version;
  if (action === "startvm") {
    const check = input("StartVMStatusCheckType")?.trim();
    if (check) parameters.StartVMStatusCheckType = check;
    const interval = input("StartVMWaitTimeBasedCheckInterval")?.trim();
    if (interval) {
      parameters.StartVMWaitTimeBasedCheckInterval = String(integer("StartVMWaitTimeBasedCheckInterval", interval));
    }
    for (const name of ["StartVMWaitingNumberOfStatusNotifications", "StartVMAppHealthyHeartbeatTimeout"]) {
      const parameter = `HyperV_${name}`;
      const value = (input(name) || input(parameter))?.trim();
      if (value) parameters[parameter] = String(integer(name, value));
    }
  }

  // Windows PowerShell -File can interpret a leading dash as a parameter.
  for (const [name, value] of Object.entries(parameters)) {
    if (!value || /^[-\u2013\u2014\u2015]|[\r\n\0]/.test(value)) {
      throw new Error(`Invalid PowerShell argument for ${name}.`);
    }
  }
  return parameters;
}

export async function run(platform = process.platform): Promise<void> {
  const sshMode = /^(true|1|on|yes)$/i.test(getInput("SSHMode")?.trim() || "");
  if (!sshMode && platform !== "win32") {
    throw new Error("PowerShell remoting requires Windows. Please enable SSH mode.");
  }

  const parameters = scriptParameters();
  if (sshMode) {
    const timeout = integer("SSHTimeout", getInput("SSHTimeout") || "1800", 1, 2147483);
    // getInput writes the value to debug logs, including individual lines of private keys.
    const privateKey = _vault.retrieveSecret("INPUT_SSHPRIVATEKEY");
    const password = _vault.retrieveSecret("INPUT_SSHPASSWORD");
    if (!privateKey?.trim() && !password) {
      throw new Error("Provide SSHPassword or SSHPrivateKey for SSH mode.");
    }
    const client = new PowerShellSSHClient({
      host: getInput("SSHHostName") || parameters.ComputerName,
      port: integer("SSHPort", getInput("SSHPort") || "22", 1, 65535),
      username: getInput("SSHUsername", true),
      ...(privateKey?.trim() ? { privateKey } : { password }),
    }, shell);
    await client.executeScript(scriptPath, parameters, timeout * 1000);
    return;
  }

  const args = Object.entries(parameters).flatMap(([name, value]) => [`-${name}`, value]);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(shell, ["-NoProfile", "-NonInteractive", "-File", scriptPath, ...args], {
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`PowerShell exited with ${signal || "code " + code}.`));
    });
  });
}

if (require.main === module) {
  run().catch(error => {
    setResult(TaskResult.Failed, error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
