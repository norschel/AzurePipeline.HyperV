# Hyper-V Server task

Remote control a virtual machine on a (remote) Hyper-V Server. The Azure Pipelines task supports start and stop a virtual machine plus create, restore and delete Hyper-V snapshots (without SCVMM).

## Requirements

Use Azure Pipelines agent 4.265.1 or later for the Node 24 runner. Older agents with Node 20 can use the fallback handler. Both connection modes work without SCVMM.

**PowerShell remoting (default)**

* Windows build agent only
* Build Agent must have Hyper-V PowerShell cmdlets installed
* Hyper-V PowerShell cmdlets must be compatible with your Hyper-V server (please check Microsoft Hyper-V documention)
* Documentation: [Remotely manage Hyper-V -> Availability and compatibility](https://technet.microsoft.com/en-us/library/dn632582.aspx)
and [Hyper-V Module](https://technet.microsoft.com/itpro/powershell/windows/hyper-v/index)
* Build Agent service user must be member of "Hyper-V Administrators" group on (remote) Hyper-V server

**SSH mode**

* Build agent can run on Windows, Linux or macOS
* Hyper-V server must run an OpenSSH server and have Windows PowerShell and the Hyper-V PowerShell cmdlets installed
* SSH user must be member of "Hyper-V Administrators" group on the Hyper-V server

## Configuration

* Set `Computername` and provide one or more exact, comma-separated names in `VMName`. Empty names, duplicates and wildcards are rejected.
* Use `SnapshotName` for `CreateSnapshot`, `RestoreSnapshot` and `RemoveSnapshot`. The task checks the exact checkpoint name on all target VMs before changing any checkpoints.
* For `StartVM`, choose `HeartBeatApplicationsHealthy` (default), `WaitingTime` or `None` in `StartVMStatusCheckType`. The default requires a healthy application heartbeat on every VM. `None` skips startup verification.
  * `StartVMAppHealthyHeartbeatTimeout` sets the timeout for a healthy heartbeat or the running state. The default is 300 seconds. A timeout fails the task.
  * `WaitingTime` waits until every VM is running, then waits another `StartVMWaitTimeBasedCheckInterval` seconds (default 300). Set it to 0 to skip the extra delay. `StartVMWaitingNumberOfStatusNotifications` limits progress messages during that delay (default 30).
* `ShutdownVM` requests a shutdown and forces power off for VMs still pending after five minutes. `TurnOffVM` forces power off immediately. Unsaved data can be lost.
* Optionally set `HyperVPsModuleVersion` to an installed Hyper-V module version.
* Enable SSH mode and provide SSH credentials when running the task from a non-Windows build agent or when PowerShell remoting is unavailable:
  * SSH Hostname (optional, defaults to the host name) and SSH Port (default 22)
  * SSH Username plus either SSH Password or SSH Private Key (the private key takes precedence). Supply both kinds of credentials through [secret variables](https://learn.microsoft.com/en-us/azure/devops/pipelines/security/secrets).
  * `SSHTimeout` covers connection, upload, execution and cleanup (default 1800 seconds). Increase it for long-running operations.

## Changelog

* Changes since 5.1.65: Replaced DISM based HyperV PowerShell cmdlet check; refactored code, removed preview state  
* Changes since 5.1.70: Added author to task.json
* Changes since 6.0.0: Added support for multiple VMs names in one build step, added support for deleting snapshots, code refactoring and cleanup
* Changes since 6.0.8: Added information about data protection
* Changes since 6.1.0: Adapted Azure DevOps rebranding in certain files/places, opensourced version on GitHub
* Changes since 7.0.0: Moved from Powershell to Powershell3 execution handler, added direct turn off of VMs, renamed action StopVM to ShutdownVM, fixed bug in vmeventing (missing parameter), refactored code based on PSScriptAnalyzer
* Changes since 7.0.36: Removed non-existent parameter for hyperv cmdlet version 1.0 (only affects old hyper-v versions -> pre Win 2016)
* Changes since 7.0.62: Added additional support for older hyperv cmdlet version 1.1 (only affects old hyper-v versions -> pre Win 2016)
* Changes since 7.0.66: Fixed loading of older cmdlet versions, added some additional debug outputs (could be enabled with system.debug = true)
* Changes since 8.0.0: Removed support for old TFS legacy versions, in the future only support for AzD pipelines (2020+) is provided, taking over the maintenance from AIT
* Changes since 8.0.31: Fixed SDK copied to wrong location
* Changes since 9.0.0: Migrate GH action core script (incl. AzP logging lib) to Az Pipelines task, add SSH support from GH Action action, cross platform support
* Changes since 9.1.0 include Node 24 support, stricter VM and checkpoint validation, bounded startup checks and separate temporary folders for parallel SSH runs. Existing snapshot action names still work.

## Known limitations


## Additional Links

## Privacy information

This extension operates completely locally and does not process any personal data on external computers.
For general information on data protection, please refer to our data protection declaration.
