// Text for the General project, in English and Simplified Chinese. English is the fallback: any
// other app language shows English, and a key missing in Chinese shows its English text.
import { defineTranslations } from "@getpaseo/plugin/client";

const en = {
  title: "General",
  newChat: "New chat",
  empty: "Talk about anything, outside any project",
  openFailed: "Couldn't open the chat folder",
};

const zhCN = {
  title: "通用",
  newChat: "新对话",
  empty: "不属于任何项目，随便聊",
  openFailed: "无法打开对话文件夹",
};

export const chatText = defineTranslations({
  resources: {
    en,
    "zh-CN": zhCN,
    // The base code too, in case the app reports Chinese without its region.
    zh: zhCN,
  },
});
