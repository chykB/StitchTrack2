"use client";
import { useSyncExternalStore } from "react";
const subscribe = () => () => {};
const getClientSnapshot = () => true;
const getServerSnapshot = () => false;
// False during server rendering and hydration; true once React can run event handlers.
export function useHydrated() {
  return useSyncExternalStore(subscribe, getClientSnapshot, getServerSnapshot);
}
