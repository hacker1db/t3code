import {
  CLI_NAME as ZEROBIT_CLI_NAME,
  PRODUCT_NAME as ZEROBIT_PRODUCT_NAME,
  PRODUCT_SHORT_NAME as ZEROBIT_PRODUCT_SHORT_NAME,
} from "@t3tools/brand";
// Zerobit Code's names appear only in fork builds (ZEROBIT_MOBILE=1, see app.config.ts, which
// also sets EXPO_PUBLIC_ZEROBIT_MOBILE for Metro to inline); upstream builds keep stock T3 Code's.
// Read from the inlined env, not expo-constants, so plain unit tests can import this module.
const forkBuild = process.env.EXPO_PUBLIC_ZEROBIT_MOBILE === "1";

export const PRODUCT_NAME = forkBuild ? ZEROBIT_PRODUCT_NAME : "T3 Code";
export const PRODUCT_SHORT_NAME = forkBuild ? ZEROBIT_PRODUCT_SHORT_NAME : "T3";
export const CLI_NAME = forkBuild ? ZEROBIT_CLI_NAME : "t3";
