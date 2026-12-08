// Imported first by main.ts, before any module reads the environment.
import { applyBrandEnvironment } from "@t3tools/brand";

// Stock T3 Code's T3CODE_* values (its shell profile, its terminals) must never reach this app or
// the backend it starts; ZEROBIT_* values take their place.
applyBrandEnvironment(process.env);
