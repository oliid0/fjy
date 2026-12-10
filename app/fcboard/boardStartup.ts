import { Capacitor } from "@capacitor/core";

let androidBoardPresented = false;

export const markBoardPresented = () => {
  androidBoardPresented = true;
};

export const boardServicesMayPrepare = () =>
  androidBoardPresented || Capacitor.getPlatform() !== "android";
