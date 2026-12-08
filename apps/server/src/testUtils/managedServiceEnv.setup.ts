import { SERVICE_LAUNCHER_CONTEXT_ENV } from "../cloud/serviceProtocol.ts";
import { GLOBAL_INSTRUCTIONS_CONFIG_ENV } from "../provider/GlobalInstructions.ts";

// Agents inside a managed T3 service inherit its home and launcher context; CI has neither.
for (const name of ["T3CODE_HOME", "T3_BOOT_SERVICE_UNIT", SERVICE_LAUNCHER_CONTEXT_ENV]) {
  delete process.env[name];
}

// The fork injects personal instructions named in the developer's
// ~/.config/t3code-fork/instructions.json into every turn; point tests at a file that is never there.
process.env[GLOBAL_INSTRUCTIONS_CONFIG_ENV] = "/nonexistent/t3code-test/instructions.json";
