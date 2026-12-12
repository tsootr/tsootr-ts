/**
 * @tsootr/cli: the kit CLI of RFC 0009. `tsootr <verb>` runs the built-in verbs, the providers' and the modules'
 * commands; `dev` and `start` supervise the processes of `tsootr.toml`; `doctor` checks an app.
 */
export {
  AboutCommand,
  builtinCommands,
  DevCertCommand,
  DoctorCommand,
  KeyGenerateCommand,
  ListCommand,
  setEnvValue,
  TestCommand,
} from './commands/builtin'
export { MakeModuleCommand, makeCommands, registerModule } from './commands/make'
export { type Check, type DoctorReport, doctor, moduleRoles } from './doctor'
export { BufferedIO, commandHelp } from './io'
export { CliKernel, EXIT, envFlag } from './kernel'
export { createCli, findRoot } from './main'
export { type Manifest, type ManifestProblem, type ProcessEntry, readManifest, validateManifest } from './manifest'
export { DevCommand, type ProcessSpec, processSpec, StartCommand, Supervisor, startSpecs } from './supervisor'
