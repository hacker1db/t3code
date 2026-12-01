import Constants from "expo-constants";

const appVariant = Constants.expoConfig?.extra?.appVariant;
// Zerobit Code's icon only in fork builds (ZEROBIT_MOBILE=1, see app.config.ts); upstream builds
// keep stock T3 Code's.
const forkBuild = Constants.expoConfig?.extra?.forkBuild === true;

export const T3_CODE_BRAND_MARK_SOURCE = forkBuild
  ? appVariant === "development"
    ? require("../../../../assets/zerobit/dev/ios-1024.png")
    : appVariant === "preview"
      ? require("../../../../assets/zerobit/nightly/ios-1024.png")
      : require("../../../../assets/zerobit/prod/ios-1024.png")
  : appVariant === "development"
    ? require("../../../../assets/dev/blueprint-ios-1024.png")
    : appVariant === "preview"
      ? require("../../../../assets/nightly/nightly-ios-1024.png")
      : require("../../../../assets/prod/black-ios-1024.png");
