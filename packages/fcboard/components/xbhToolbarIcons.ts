/** Trusted static com.xbh.whiteboard 5.2.461 APK vectors, preserving paths and clips. */
const commonPenBody =
  '<path fill="#c4c4c4" d="M0,0h32v21h-32z" fill-opacity="0" /><path fill="#010101" d="M11.5,0L20.5,0C21.32,0 22,0.66 22,1.49L22,16.5C22,17.33 21.32,18 20.5,18L11.5,18C10.67,18 10,17.33 10,16.5L10,1.49C10,0.66 10.67,0 11.5,0Z" fill-rule="evenodd" /><path fill="#fcfcfe" d="M10,15.11L22,15.11L22,15.86L10,15.86L10,15.11Z" fill-rule="evenodd" />';

export const xbhToolbarIcons = {
  // Touch mode paths from the factory toolbar.
  single: {
    viewBox: "0 0 52.0 52.0",
    body: '<path fill="none" d="M44.417,41.167H20.583V47.667H44.417V41.167Z" stroke="currentColor" stroke-width="3.25" stroke-linejoin="round" /><path fill="none" d="M20.584,41.167C13.521,33.45 9.469,28.978 8.427,27.751C6.863,25.91 7.52,23.829 11.433,23.829C15.346,23.829 17.603,29.555 20.584,29.555C20.601,29.559 20.603,22.236 20.587,7.588C20.585,5.792 22.039,4.335 23.835,4.333H23.838C25.636,4.333 27.093,5.79 27.093,7.588V16.265C35.73,17.574 40.426,18.297 41.18,18.432C42.312,18.635 44.417,19.716 44.417,22.824C44.417,24.896 44.417,30.288 44.417,41.167H20.584Z" stroke="currentColor" stroke-width="3.25" stroke-linejoin="round" fill-rule="evenodd" />',
  },
  multi: {
    viewBox: "0 0 52.0 52.0",
    body: '<path fill="none" d="M15.408,40.594L7.095,29.233C5.559,27.134 5.979,24.192 8.041,22.607C9.948,21.139 12.648,21.315 14.349,23.016L17.333,26V7.854C17.333,5.91 18.91,4.333 20.854,4.333C22.799,4.333 24.375,5.91 24.375,7.854V6.771C24.375,4.826 25.951,3.25 27.896,3.25C29.84,3.25 31.417,4.826 31.417,6.771V7.854C31.417,5.91 32.993,4.333 34.937,4.333C36.882,4.333 38.458,5.91 38.458,7.854V12.188C38.458,10.243 40.035,8.667 41.979,8.667C43.924,8.667 45.5,10.243 45.5,12.188V32.833C45.5,35.792 44.592,38.702 42.921,41.144C40.144,45.203 35.517,47.667 30.598,47.667H29.347C23.839,47.667 18.661,45.039 15.408,40.594Z" stroke="currentColor" stroke-width="3.25" stroke-linecap="round" stroke-linejoin="round" />',
  },
  pen: {
    viewBox: "0 0 28.0 28.0",
    body: '<g><defs><clipPath id="xbh-pen-0"><path d="M-1,-1h28v28h-28z" /></clipPath></defs><path fill="currentColor" d="M12.16,20.4L5.68,13.92L2.11,23C1.96,23.38 2.15,23.82 2.53,23.97C2.71,24.04 2.9,24.04 3.08,23.97L12.16,20.4Z" fill-rule="evenodd" clip-path="url(#xbh-pen-0)" /><path fill="currentColor" d="M4.93,14.79L11.29,21.15C11.88,21.74 12.83,21.74 13.41,21.15L24.02,10.54C24.61,9.96 24.61,9.01 24.02,8.42L17.66,2.06C17.07,1.47 16.12,1.47 15.54,2.06L4.93,12.67C4.34,13.25 4.34,14.2 4.93,14.79ZM6.84,13.73L12.35,19.24L22.11,9.48L16.6,3.97L6.84,13.73Z" fill-rule="evenodd" clip-path="url(#xbh-pen-0)" /><path fill="none" d="M21.56,13.01L13.07,4.52" stroke="currentColor" stroke-width="2.1" clip-path="url(#xbh-pen-0)" /></g>',
  },
  eraser: {
    viewBox: "0 0 28.0 28.0",
    body: '<path fill="#ffffff" d="M-0.999,0h28v28h-28z" fill-opacity="0.0" /><path fill="none" d="M22.28,10.12C23.31,11.14 23.31,12.8 22.28,13.83L15.04,21.07L4.93,10.96L12.17,3.72C13.19,2.69 14.86,2.69 15.88,3.72L22.28,10.12Z" stroke="currentColor" stroke-width="1.925" /><path fill="none" d="M15.04,21.07L13.77,22.34C11.68,24.43 8.28,24.43 6.19,22.34L1.73,17.87C0.7,16.85 0.7,15.19 1.73,14.16L4.93,10.96L15.04,21.07Z" stroke="currentColor" stroke-width="1.925" /><path fill="none" d="M9.78,23.82L26.12,23.82" stroke="currentColor" stroke-width="1.925" stroke-linecap="round" />',
  },
  select: {
    viewBox: "0 0 28.0 28.0",
    body: '<path fill="none" d="M13,23.5L5.12,23.5C3.67,23.5 2.5,22.32 2.5,20.87L2.5,5.12C2.5,3.67 3.67,2.5 5.12,2.5L20.87,2.5C22.32,2.5 23.5,3.67 23.5,5.12L23.5,13.07" stroke="currentColor" stroke-width="1.925" stroke-linecap="round" /><path fill="none" d="M22.77,17.22C23.65,17.6 23.45,18.9 22.49,19.02L19.5,19.35C19.36,19.36 19.24,19.46 19.2,19.6L18.35,22.49C18.08,23.42 16.76,23.39 16.53,22.45L14.6,14.34C14.52,14.03 14.83,13.78 15.11,13.9L22.77,17.22Z" stroke="currentColor" stroke-width="1.925" stroke-linejoin="round" />',
  },
  toolbox: {
    viewBox: "0 0 28.0 28.0",
    body: '<path fill="none" d="M21.75,7.75C22.71,7.75 23.5,8.53 23.5,9.5L23.5,20.87C23.5,22.32 22.32,23.5 20.87,23.5L5.12,23.5C3.67,23.5 2.5,22.32 2.5,20.87L2.5,9.5C2.5,8.53 3.28,7.75 4.25,7.75L21.75,7.75Z" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round" /><path fill="none" d="M3.37,7.75L5.27,3.95C5.71,3.06 6.62,2.5 7.62,2.5L18.37,2.5C19.37,2.5 20.28,3.06 20.72,3.95L22.62,7.75" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" /><path fill="currentColor" d="M17.13,13.06C17.11,13.05 16.97,12.96 16.94,12.96C16.92,12.96 16.76,12.97 16.73,12.98L15.53,14.14C15.29,14.38 14.89,14.38 14.56,14.05C14.23,13.72 14.23,13.32 14.47,13.08L15.55,12C15.69,11.85 15.68,11.62 15.55,11.48C15.43,11.44 15.17,11.33 15.04,11.3C14.91,11.27 14.78,11.26 14.65,11.25C14.52,11.24 14.39,11.24 14.25,11.26C14.12,11.27 13.99,11.28 13.86,11.31C13.8,11.33 13.74,11.34 13.67,11.36C13.61,11.38 13.55,11.4 13.48,11.42C13.42,11.45 13.36,11.47 13.3,11.5C13.24,11.52 13.18,11.55 13.12,11.58C13.07,11.62 13.01,11.65 12.95,11.68C12.9,11.72 12.84,11.75 12.79,11.79C12.68,11.87 12.58,11.95 12.49,12.05C12.39,12.14 12.3,12.23 12.22,12.34C12.14,12.44 12.06,12.55 12,12.66C11.96,12.72 11.93,12.78 11.9,12.84C11.87,12.89 11.84,12.95 11.82,13.01C11.79,13.08 11.77,13.14 11.75,13.2C11.73,13.26 11.71,13.32 11.69,13.39C11.66,13.52 11.63,13.64 11.61,13.78C11.6,13.84 11.6,13.91 11.6,13.97C11.59,14.04 11.59,14.1 11.59,14.17C11.59,14.3 11.6,14.43 11.62,14.56C11.64,14.69 11.67,14.82 11.71,14.95L9.36,16.74C9.3,16.78 9.24,16.83 9.18,16.88C8.48,17.58 8.39,18.64 9.18,19.43C9.97,20.23 11.03,20.14 11.73,19.43C11.95,19.17 13.66,16.91 13.66,16.91C13.78,16.95 13.93,16.97 14.06,16.99C14.19,17.01 14.32,17.02 14.45,17.02C14.58,17.03 14.71,17.02 14.85,17C14.98,16.98 15.11,16.96 15.23,16.92C15.36,16.89 15.49,16.85 15.61,16.8C15.73,16.74 15.85,16.68 15.96,16.62C16.07,16.55 16.18,16.47 16.28,16.39C16.39,16.31 16.48,16.22 16.58,16.12C16.67,16.03 16.75,15.93 16.83,15.82C16.9,15.71 16.97,15.6 17.04,15.48C17.1,15.37 17.15,15.25 17.2,15.12C17.24,15 17.28,14.87 17.31,14.74C17.33,14.61 17.35,14.48 17.36,14.35C17.37,14.22 17.37,14.09 17.36,13.96C17.36,13.82 17.34,13.69 17.31,13.56C17.29,13.43 17.17,13.18 17.13,13.06ZM10.58,18.87C10.54,18.87 10.35,18.88 10.3,18.87C10.25,18.85 10.08,18.79 10.04,18.76C10,18.73 9.86,18.6 9.84,18.56C9.82,18.52 9.74,18.34 9.73,18.3C9.73,18.25 9.72,18.06 9.73,18.01C9.75,17.97 9.81,17.79 9.84,17.75C9.87,17.72 10,17.57 10.04,17.55C10.08,17.53 10.25,17.45 10.3,17.44C10.35,17.44 10.54,17.43 10.58,17.44C10.63,17.46 10.81,17.52 10.85,17.55C10.88,17.58 11.02,17.71 11.05,17.75C11.07,17.79 11.15,17.97 11.16,18.01C11.16,18.04 11.17,18.2 11.17,18.23C11.16,18.27 11.13,18.39 11.12,18.43C11.09,18.47 10.99,18.64 10.96,18.67C10.92,18.7 10.63,18.85 10.58,18.87Z" fill-rule="evenodd" />',
  },
  undo: {
    viewBox: "0 0 28.0 28.0",
    body: '<path fill="none" d="M7.31,2.93L2.93,7.31L7.31,11.68" stroke="currentColor" stroke-width="1.925" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M3.81,7.31L15.47,7.31C19.49,7.31 22.9,10.71 23.05,14.88C23.22,19.28 19.71,23.06 15.47,23.06L9.06,23.06" stroke="currentColor" stroke-width="1.925" stroke-linecap="round" stroke-linejoin="round" />',
  },
  redo: {
    viewBox: "0 0 28.0 28.0",
    body: '<path fill="none" d="M18.68,2.93L23.06,7.31L18.68,11.68" stroke="currentColor" stroke-width="1.925" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M22.18,7.31L10.52,7.31C6.5,7.31 3.1,10.71 2.94,14.88C2.77,19.28 6.28,23.06 10.52,23.06L16.93,23.06" stroke="currentColor" stroke-width="1.925" stroke-linecap="round" stroke-linejoin="round" />',
  },
  shape: {
    viewBox: "0 0 28.0 28.0",
    body: '<path fill="none" d="M16.5,16.5m-7,0a7,7 0,1 1,14 0a7,7 0,1 1,-14 0" stroke="currentColor" stroke-width="1.925" /><path fill="none" d="M12.12,21.75L5.12,21.75C3.67,21.75 2.5,20.57 2.5,19.12L2.5,5.12C2.5,3.67 3.67,2.5 5.12,2.5L19.12,2.5C20.57,2.5 21.75,3.67 21.75,5.12L21.75,12.12" stroke="currentColor" stroke-width="1.925" />',
  },
  mindmap: {
    viewBox: "0 0 24.0 24.0",
    body: '<path fill="none" d="M13.35,12L21,12" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M13.35,21L21,21" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M13.35,3L20.99,3" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M3.01,12C3.01,12 2.74,12 4.26,12C8.16,12 5.56,19.71 9.45,21M9.45,3C5.56,4.28 8.16,12 4.26,12M4.26,12L9.45,12" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round" />',
  },
  table: {
    viewBox: "0 0 24.0 24.0",
    body: '<path fill="#c4c4c4" d="M4.5,3.75L19.5,3.75A2.25,2.25 0,0 1,21.75 6L21.75,18A2.25,2.25 0,0 1,19.5 20.25L4.5,20.25A2.25,2.25 0,0 1,2.25 18L2.25,6A2.25,2.25 0,0 1,4.5 3.75z" fill-opacity="0.0" /><path fill="none" d="M4.5,3.75L19.5,3.75A2.25,2.25 0,0 1,21.75 6L21.75,18A2.25,2.25 0,0 1,19.5 20.25L4.5,20.25A2.25,2.25 0,0 1,2.25 18L2.25,6A2.25,2.25 0,0 1,4.5 3.75z" stroke="currentColor" stroke-width="1.65" /><path fill="none" d="M2.25,8.25L21.75,8.25" stroke="currentColor" stroke-width="1.65" /><path fill="none" d="M2.25,14.25L21.75,14.25" stroke="currentColor" stroke-width="1.65" /><path fill="none" d="M12,8.25L12,20.25" stroke="currentColor" stroke-width="1.65" />',
  },
  ruler: {
    viewBox: "0 0 24.0 24.0",
    body: '<path fill="none" d="M18.39,2.64C17.76,2.01 16.73,2.01 16.1,2.64L15.28,3.46L13.31,5.43L9.37,9.37L5.43,13.31L3.46,15.28L2.64,16.1C2.01,16.73 2.01,17.76 2.64,18.39L5.6,21.35C6.23,21.98 7.26,21.98 7.89,21.35L21.35,7.89C21.98,7.26 21.98,6.23 21.35,5.6L18.39,2.64Z" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round" /><path fill="none" d="M3.46,15.28L15.28,3.46" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M4.12,14.62L6.22,16.72" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M6.75,11.99L9.9,15.14" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M9.37,9.37L11.47,11.47" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M11.99,6.75L15.14,9.9" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M14.62,4.12L16.72,6.22" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" />',
  },
  signal: {
    viewBox: "0 0 24.0 24.0",
    body: '<path fill="none" d="M20.25,5.25C21.49,5.25 22.5,6.25 22.5,7.5L22.5,12.53C22.5,13.06 22.31,13.57 21.97,13.97L18.67,17.94C18.24,18.45 17.61,18.75 16.94,18.75L7.05,18.75C6.38,18.75 5.75,18.45 5.32,17.94L2.02,13.97C1.68,13.57 1.5,13.06 1.5,12.53L1.5,7.5C1.5,6.25 2.5,5.25 3.75,5.25L20.25,5.25Z" stroke="currentColor" stroke-width="1.65" /><path fill="none" d="M6,11.25L18,11.25" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" />',
  },
  document: {
    viewBox: "0 0 24.0 24.0",
    body: '<path fill="none" d="M3.75,19.5C3.75,20.74 4.75,21.75 6,21.75L18,21.75C19.24,21.75 20.25,20.74 20.25,19.5L20.25,8.56C20.25,8.36 20.17,8.17 20.03,8.03L14.46,2.46C14.32,2.32 14.13,2.25 13.93,2.25L6,2.25C4.75,2.25 3.75,3.25 3.75,4.5L3.75,19.5Z" stroke="currentColor" stroke-width="1.65" /><path fill="none" d="M14.25,2.25L14.25,6.75C14.25,7.57 14.92,8.25 15.75,8.25L20.25,8.25" stroke="currentColor" stroke-width="1.65" /><path fill="none" d="M8.25,12.3L15.75,12.3M8.25,16.8L12.75,16.8" stroke="currentColor" stroke-width="1.65" />',
  },
  media: {
    viewBox: "0 0 24.0 24.0",
    body: '<path fill="none" d="M5.25,3L18.75,3A2.25,2.25 0,0 1,21 5.25L21,18.75A2.25,2.25 0,0 1,18.75 21L5.25,21A2.25,2.25 0,0 1,3 18.75L3,5.25A2.25,2.25 0,0 1,5.25 3z" stroke="currentColor" stroke-width="1.65" /><path fill="none" d="M15,11.5C15.35,11.73 15.35,12.26 15,12.49L10.68,15.37C10.28,15.64 9.75,15.35 9.75,14.87L9.75,9.12C9.75,8.64 10.28,8.35 10.68,8.62L15,11.5Z" stroke="currentColor" stroke-width="1.65" />',
  },
  website: {
    viewBox: "0 0 24.0 24.0",
    body: '<path fill="none" d="M21.63,12C21.63,6.61 17.27,2.25 11.88,2.25C6.5,2.25 2.13,6.61 2.13,12C2.13,17.38 6.5,21.75 11.88,21.75M12.86,2.29C12.86,2.29 15.78,6.15 15.78,12" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round" /><path fill="none" d="M10.91,21.7C10.91,21.7 7.98,17.84 7.98,11.99C7.98,6.14 10.91,2.29 10.91,2.29M2.75,15.41L11.88,15.41M2.75,8.58L21.02,8.58" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round" /><path fill="none" d="M21.47,18.84L18.97,19.12L17.85,21.37C17.62,21.82 16.94,21.6 16.82,21.05L15.6,15.09C15.5,14.62 15.92,14.32 16.33,14.57L21.51,17.76C22,18.06 21.97,18.78 21.47,18.84Z" stroke="currentColor" stroke-width="1.65" />',
  },
  fourline: {
    viewBox: "0 0 24.0 24.0",
    body: '<path fill="none" d="M2.25,6C2.25,4.75 3.25,3.75 4.5,3.75L19.5,3.75C20.74,3.75 21.75,4.75 21.75,6L21.75,18C21.75,19.24 20.74,20.25 19.5,20.25L4.5,20.25C3.25,20.25 2.25,19.24 2.25,18L2.25,6Z" stroke="currentColor" stroke-width="1.65" /><path fill="none" d="M2.25,12L21.75,12" stroke="currentColor" stroke-width="1.65" /><path fill="none" d="M2.25,7.93L21.75,7.93" stroke="currentColor" stroke-width="1.65" /><path fill="none" d="M2.25,16.06L21.75,16.06" stroke="currentColor" stroke-width="1.65" />',
  },
  transfer: {
    viewBox: "0 0 24.0 24.0",
    body: '<path fill="none" d="M16.5,7.49L20.48,3.51" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" /><path fill="none" d="M10.5,3L5.25,3C4,3 3,4 3,5.25L3,18.75C3,19.99 4,21 5.25,21L18.75,21C19.99,21 21,19.99 21,18.75L21,13.5M15.75,3L20.7,3C20.86,3 21,3.13 21,3.29L21,8.25" stroke="currentColor" stroke-width="1.65" /><path fill="currentColor" d="M10.91,12.89L9.3,12.89C9.08,12.89 8.94,12.68 9.01,12.49L10.62,8.29C10.63,8.26 10.64,8.23 10.66,8.21C10.68,8.19 10.7,8.16 10.72,8.15C10.75,8.13 10.78,8.12 10.81,8.11C10.83,8.1 10.87,8.09 10.9,8.09L13.59,8.09C13.81,8.09 13.95,8.31 13.87,8.51L12.94,10.79L14.69,10.79C14.95,10.79 15.09,11.1 14.92,11.29L10.62,16.19C10.41,16.43 10.02,16.22 10.11,15.92L10.91,12.89Z" fill-rule="nonzero" />',
  },
  vote: {
    viewBox: "0 0 24.0 24.0",
    body: '<path fill="none" d="M14.25,10.86L18.75,10.86C19.99,10.86 21,11.87 21,13.11L21,19.29C21,20.53 19.99,21.54 18.75,21.54L5.25,21.54C4,21.54 3,20.53 3,19.29L3,13.11C3,11.87 4,10.86 5.25,10.86L8.25,10.86" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" /><path fill="none" d="M7.476,8.017L13.517,2.947A0.763,0.763 95,0 1,14.592 3.041L17.533,6.547A0.763,0.763 95,0 1,17.439 7.621L11.398,12.691A0.763,0.763 95,0 1,10.323 12.597L7.382,9.091A0.763,0.763 95,0 1,7.476 8.017z" stroke="currentColor" stroke-width="1.5" /><path fill="none" d="M11.89,8.07L12.71,8.2C12.95,8.24 13.17,8.06 13.17,7.81L13.19,6.13" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M7.5,16.37L16.5,16.37" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" />',
  },
  timer: {
    viewBox: "0 0 24.0 24.0",
    body: '<path fill="none" d="M12,21.75C7.44,21.75 3.75,18.05 3.75,13.5C3.75,8.94 7.44,5.25 12,5.25C16.55,5.25 20.25,8.94 20.25,13.5C20.25,18.05 16.55,21.75 12,21.75Z" stroke="currentColor" stroke-width="1.65" /><path fill="none" d="M9.74,2.25L14.24,2.25" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M12,2.25L12,5.25" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M12.75,11.25L12.75,14.25" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M9.75,14.25L12.75,14.25" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" />',
  },
  split: {
    viewBox: "0 0 28.0 28.0",
    body: '<path fill="none" d="M10.37,2.5C10.85,2.5 11.25,2.89 11.25,3.37L11.25,22.62C11.25,23.1 10.85,23.5 10.37,23.5L5.12,23.5C3.67,23.5 2.5,22.32 2.5,20.87L2.5,5.12C2.5,3.67 3.67,2.5 5.12,2.5L10.37,2.5Z" stroke="currentColor" stroke-width="1.925" /><path fill="none" d="M20.87,2.5C22.32,2.5 23.5,3.67 23.5,5.12L23.5,20.87C23.5,22.32 22.32,23.5 20.87,23.5L15.62,23.5C15.14,23.5 14.75,23.1 14.75,22.62L14.75,3.37C14.75,2.89 15.14,2.5 15.62,2.5L20.87,2.5Z" stroke="currentColor" stroke-width="1.925" />',
  },
  previous: {
    viewBox: "0 0 28.0 28.0",
    body: '<path fill="none" d="M16.06,6.87L10.37,12.56C10.13,12.8 10.13,13.19 10.37,13.43L16.06,19.12" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" />',
  },
  next: {
    viewBox: "0 0 28.0 28.0",
    body: '<path fill="none" d="M9.93,19.12L15.62,13.43C15.86,13.19 15.86,12.8 15.62,12.56L9.93,6.87" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" />',
  },
  add: {
    viewBox: "0 0 21.0 21.0",
    body: '<path fill="#449afb" d="M10.2608,10.2608m-10.2608,0a10.2608,10.2608 0,1 1,20.5216 0a10.2608,10.2608 0,1 1,-20.5216 0" stroke="none" stroke-width="1.0" fill-rule="evenodd" /><path fill="none" d="M5.2608,10.2608L15.2608,10.2608" stroke="#ffffff" stroke-width="1.0" stroke-linecap="round" fill-rule="evenodd" /><path fill="none" d="M10.2608,5.2608L10.2608,15.2608" stroke="#ffffff" stroke-width="1.0" stroke-linecap="round" fill-rule="evenodd" />',
  },
  save: {
    viewBox: "0 0 20.0 20.0",
    body: '<path fill="none" d="M2.5,4.37C2.5,3.33 3.33,2.5 4.37,2.5L13.23,2.5C13.56,2.5 13.88,2.63 14.11,2.86L17.13,5.88C17.36,6.11 17.5,6.43 17.5,6.76L17.5,15.62C17.5,16.66 16.66,17.5 15.62,17.5L12.5,17.5L8.75,17.5L4.37,17.5C3.33,17.5 2.5,16.66 2.5,15.62L2.5,10L2.5,4.37Z" stroke="#010101" stroke-width="1.375" stroke-linejoin="round" /><path fill="none" d="M17.25,11L8.25,11C7.14,11 6.25,11.89 6.25,13L6.25,17" stroke="#010101" stroke-width="1.38" /><path fill="#010101" d="M13.18,2.5C13.18,2.11 12.88,1.81 12.5,1.81C12.11,1.81 11.81,2.11 11.81,2.5L11.81,4.37Q11.81,4.51 11.78,4.65Q11.75,4.74 11.71,4.83C11.65,4.97 11.57,5.1 11.46,5.21C11.35,5.32 11.22,5.4 11.08,5.46C10.94,5.53 10.78,5.56 10.62,5.56L8.12,5.56Q7.98,5.56 7.84,5.53Q7.75,5.5 7.66,5.46Q7.56,5.42 7.48,5.37Q7.37,5.3 7.28,5.21Q7.19,5.12 7.12,5.01Q7.07,4.93 7.03,4.83C6.96,4.69 6.93,4.53 6.93,4.37L6.93,2.5L5.56,2.5L5.56,4.37Q5.56,4.65 5.62,4.92Q5.67,5.15 5.76,5.37Q5.85,5.59 5.98,5.78Q6.12,6 6.31,6.18Q6.49,6.37 6.71,6.51Q6.9,6.64 7.12,6.73Q7.34,6.82 7.57,6.87Q7.84,6.93 8.12,6.93L10.62,6.93Q10.9,6.93 11.17,6.87Q11.4,6.82 11.62,6.73C11.92,6.6 12.2,6.42 12.43,6.18Q12.62,6 12.76,5.78Q12.89,5.59 12.98,5.37Q13.07,5.15 13.12,4.92Q13.18,4.65 13.18,4.37L13.18,2.5Z" fill-rule="evenodd" /><path fill="none" d="M10,14.2L13.75,14.2" stroke="#010101" stroke-width="1.375" stroke-linecap="round" stroke-linejoin="round" />',
  },
  qr: {
    viewBox: "0 0 20.0 20.0",
    body: '<path fill="none" d="M5.87,1.5C6.91,1.5 7.75,2.34 7.75,3.37L7.75,5.87C7.75,6.91 6.91,7.75 5.87,7.75L3.37,7.75C2.33,7.75 1.5,6.91 1.5,5.87L1.5,3.37C1.5,2.34 2.33,1.5 3.37,1.5L5.87,1.5Z" stroke="currentColor" stroke-width="1.375" /><path fill="none" d="M5.87,10.25C6.91,10.25 7.75,11.09 7.75,12.12L7.75,14.62C7.75,15.66 6.91,16.5 5.87,16.5L3.37,16.5C2.33,16.5 1.5,15.66 1.5,14.62L1.5,12.12C1.5,11.09 2.33,10.25 3.37,10.25L5.87,10.25Z" stroke="currentColor" stroke-width="1.375" /><path fill="none" d="M14.62,1.5C15.66,1.5 16.5,2.34 16.5,3.37L16.5,5.87C16.5,6.91 15.66,7.75 14.62,7.75L12.12,7.75C11.08,7.75 10.25,6.91 10.25,5.87L10.25,3.37C10.25,2.34 11.08,1.5 12.12,1.5L14.62,1.5Z" stroke="currentColor" stroke-width="1.375" /><path fill="none" d="M11.5,10.87L11.5,15.87" stroke="currentColor" stroke-width="1.375" stroke-linecap="round" /><path fill="none" d="M15.25,10.87L15.25,15.87" stroke="currentColor" stroke-width="1.375" stroke-linecap="round" />',
  },
  settings: {
    viewBox: "0 0 20.0 20.0",
    body: '<path fill="#ffffff" d="M-1,-0.999h20v20h-20z" fill-opacity="0.0" /><path fill="none" d="M17.19,9.94C17.54,9.36 17.54,8.63 17.19,8.05L13.91,2.43C13.58,1.85 12.96,1.5 12.29,1.5L5.7,1.5C5.03,1.5 4.41,1.85 4.08,2.43L0.8,8.05C0.46,8.63 0.46,9.36 0.8,9.94L4.08,15.57C4.41,16.14 5.03,16.5 5.7,16.5L12.29,16.5C12.96,16.5 13.58,16.14 13.91,15.57L17.19,9.94Z" stroke="currentColor" stroke-width="1.375" stroke-linejoin="round" /><path fill="none" d="M11.5,9C11.5,7.62 10.38,6.5 9,6.5C7.61,6.5 6.5,7.62 6.5,9C6.5,10.38 7.61,11.5 9,11.5C10.38,11.5 11.5,10.38 11.5,9Z" stroke="currentColor" stroke-width="1.375" stroke-linejoin="round" />',
  },
  splitTwo: {
    viewBox: "0 0 28.0 28.0",
    body: '<path fill="#ffffff" d="M-1,0h28v28h-28z" fill-opacity="0.0" /><path fill="none" d="M21.75,4.37C23.2,4.37 24.37,5.55 24.37,7L24.37,21C24.37,22.44 23.2,23.62 21.75,23.62L4.25,23.62C2.8,23.62 1.62,22.44 1.62,21L1.62,7C1.62,5.55 2.8,4.37 4.25,4.37L21.75,4.37Z" stroke="currentColor" stroke-width="1.925" /><path fill="none" d="M13,4.37L13,23.62" stroke="currentColor" stroke-width="1.925" />',
  },
  splitThree: {
    viewBox: "0 0 28.0 28.0",
    body: '<path fill="#ffffff" d="M-1,0h28v28h-28z" fill-opacity="0.0" /><path fill="none" d="M21.75,4.37C23.2,4.37 24.37,5.55 24.37,7L24.37,21C24.37,22.44 23.2,23.62 21.75,23.62L4.25,23.62C2.8,23.62 1.62,22.44 1.62,21L1.62,7C1.62,5.55 2.8,4.37 4.25,4.37L21.75,4.37Z" stroke="currentColor" stroke-width="1.925" /><path fill="none" d="M16.85,4.37L16.85,23.62" stroke="currentColor" stroke-width="1.925" /><path fill="none" d="M9.15,4.37L9.15,23.62" stroke="currentColor" stroke-width="1.925" />',
  },
  splitFour: {
    viewBox: "0 0 28.0 28.0",
    body: '<path fill="#ffffff" d="M-1,0h28v28h-28z" fill-opacity="0.0" /><path fill="none" d="M21.75,4.37C23.2,4.37 24.37,5.55 24.37,7L24.37,21C24.37,22.44 23.2,23.62 21.75,23.62L4.25,23.62C2.8,23.62 1.62,22.44 1.62,21L1.62,7C1.62,5.55 2.8,4.37 4.25,4.37L21.75,4.37Z" stroke="currentColor" stroke-width="1.925" /><path fill="none" d="M13,4.37L13,23.62" stroke="currentColor" stroke-width="1.925" /><path fill="none" d="M18.6,4.37L18.6,23.62" stroke="currentColor" stroke-width="1.925" /><path fill="none" d="M7.4,4.37L7.4,23.62" stroke="currentColor" stroke-width="1.925" />',
  },
  toolbarAdd: {
    viewBox: "0 0 20.0 20.0",
    body: '<path fill="#0368ff" d="M10,10m-8.125,0a8.125,8.125 0,1 1,16.25 0a8.125,8.125 0,1 1,-16.25 0" /><path fill="none" d="M10,10m-8.125,0a8.125,8.125 0,1 1,16.25 0a8.125,8.125 0,1 1,-16.25 0" stroke="#0368ff" stroke-width="1.479747" /><path fill="#fcfcfe" d="M5.57,9.26C5.16,9.26 4.83,9.58 4.83,10C4.83,10.41 5.16,10.73 5.57,10.73L9.25,10.73L9.25,14.41C9.25,14.83 9.58,15.15 9.99,15.15C10.41,15.15 10.73,14.83 10.73,14.41L10.73,10.73L14.41,10.73C14.83,10.73 15.15,10.41 15.15,10C15.15,9.58 14.83,9.26 14.41,9.26L10.73,9.26L10.73,5.58C10.73,5.16 10.41,4.84 9.99,4.84C9.58,4.84 9.25,5.16 9.25,5.58L9.25,9.26L5.57,9.26Z" fill-rule="evenodd" />',
  },
  toolbarRemove: {
    viewBox: "0 0 20.0 20.0",
    body: '<path fill="#fe3c30" d="M10,10m-8.125,0a8.125,8.125 0,1 1,16.25 0a8.125,8.125 0,1 1,-16.25 0" /><path fill="none" d="M10,10m-8.125,0a8.125,8.125 0,1 1,16.25 0a8.125,8.125 0,1 1,-16.25 0" stroke="#fe3c30" stroke-width="1.479747" /><path fill="#fcfcfe" d="M14.41,10.74L5.58,10.74C5.16,10.74 4.83,10.41 4.83,10C4.83,9.58 5.16,9.26 5.58,9.26L14.41,9.26C14.83,9.26 15.15,9.58 15.15,10C15.15,10.41 14.83,10.74 14.41,10.74Z" fill-rule="evenodd" />',
  },
  collaboration: {
    viewBox: "0 0 28.0 28.0",
    body: '<path fill="none" d="M6.046,7.454a3.977,3.977 0,1 0,7.954 0a3.977,3.977 0,1 0,-7.954 0z" stroke="#010101" stroke-width="1.925" /><path fill="none" d="M16.983,11.431a2.983,2.983 0,1 0,5.966 0a2.983,2.983 0,1 0,-5.966 0z" stroke="#010101" stroke-width="1.925" /><path fill="#010101" d="M21.96,17.42L16.98,17.42L16.98,19.35L21.96,19.35Q22.2,19.35 22.42,19.4Q22.58,19.44 22.74,19.51C22.98,19.61 23.2,19.75 23.38,19.94Q23.53,20.09 23.65,20.27Q23.74,20.41 23.81,20.58Q23.88,20.74 23.92,20.9Q23.97,21.12 23.97,21.36L23.97,24.52C23.97,25.06 24.4,25.48 24.93,25.48C25.47,25.48 25.9,25.06 25.9,24.52L25.9,21.36Q25.9,20.93 25.81,20.52Q25.73,20.17 25.59,19.83C25.39,19.36 25.11,18.94 24.74,18.58Q24.46,18.29 24.13,18.07Q23.83,17.88 23.49,17.73Q23.15,17.59 22.8,17.51Q22.39,17.42 21.96,17.42Z" fill-rule="evenodd" /><path fill="none" d="M3.06,24.52L3.06,19.37C3.06,17.18 4.83,15.4 7.03,15.4L13.01,15.4C15.2,15.4 16.98,17.18 16.98,19.37L16.98,22.72" stroke="#010101" stroke-width="1.925" stroke-linecap="round" />',
  },
  splitExit: {
    viewBox: "0 0 28.0 28.0",
    body: '<path fill="none" d="M13,3.5L20.87,3.5C22.32,3.5 23.5,4.67 23.5,6.12L23.5,21.87C23.5,23.32 22.32,24.5 20.87,24.5L13,24.5" stroke="currentColor" stroke-width="1.925" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M17.66,13.99L2.5,13.99" stroke="currentColor" stroke-width="1.925" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M7.75,19.25L2.5,14L7.75,8.75" stroke="currentColor" stroke-width="1.925" stroke-linecap="round" stroke-linejoin="round" />',
  },
  menu: {
    viewBox: "0 0 28.0 28.0",
    body: '<path fill="none" d="M2.5,4.25L23.5,4.25" stroke="currentColor" stroke-width="1.925" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M2.5,13L14.75,13" stroke="currentColor" stroke-width="1.925" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M2.5,21.75L20.26,21.75" stroke="currentColor" stroke-width="1.925" stroke-linecap="round" stroke-linejoin="round" />',
  },
  cutover: {
    viewBox: "0 0 28.0 28.0",
    body: '<path fill="#ffffff" d="M-1,-1h28v28h-28z" fill-opacity="0.0" /><path fill="none" d="M1.62,9.49L24.37,9.49" stroke="currentColor" stroke-width="1.925" stroke-linecap="round" /><path fill="none" d="M19.12,4.24L24.37,9.49" stroke="currentColor" stroke-width="1.925" stroke-linecap="round" /><path fill="none" d="M24.37,16.5L1.62,16.5" stroke="currentColor" stroke-width="1.925" stroke-linecap="round" /><path fill="none" d="M6.87,21.75L1.62,16.5" stroke="currentColor" stroke-width="1.925" stroke-linecap="round" />',
  },
  exit: {
    viewBox: "0 0 20.0 20.0",
    body: '<path fill="none" d="M9,1.5L14.62,1.5C15.66,1.5 16.5,2.34 16.5,3.37L16.5,14.62C16.5,15.66 15.66,16.5 14.62,16.5L9,16.5" stroke="currentColor" stroke-width="1.375" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M12.33,8.99L1.5,8.99" stroke="currentColor" stroke-width="1.375" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M5.25,12.75L1.5,9L5.25,5.25" stroke="currentColor" stroke-width="1.375" stroke-linecap="round" stroke-linejoin="round" />',
  },
  open: {
    viewBox: "0 0 20.0 20.0",
    body: '<path fill="none" d="M16,9.25L16,6.2C16,5.16 15.16,4.32 14.13,4.32L12.69,4.32L10.3,4.32C9.93,4.32 9.58,4.16 9.34,3.87L8.06,2.34C7.82,2.06 7.47,1.89 7.1,1.89L3.48,1.89C2.44,1.89 1.6,2.73 1.6,3.77L1.6,7.71L1.6,14" stroke="currentColor" stroke-width="1.375" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M17.08,11.28C17.59,10.45 16.99,9.38 16.01,9.38L4.74,9.38C4.26,9.38 3.82,9.65 3.61,10.09L1.6,14.31C1.2,15.14 1.81,16.1 2.73,16.1L13.42,16.1C13.85,16.1 14.26,15.87 14.48,15.5L17.08,11.28Z" stroke="currentColor" stroke-width="1.375" stroke-linejoin="round" />',
  },
  mail: {
    viewBox: "0 0 20.0 20.0",
    body: '<path fill="none" d="M15.25,15.56C16.28,15.56 17.12,14.72 17.12,13.68L17.12,9L17.12,4.31C17.12,3.27 16.28,2.43 15.25,2.43L9,2.43L2.75,2.43C1.71,2.43 0.87,3.27 0.87,4.31L0.87,9L0.87,13.68C0.87,14.72 1.71,15.56 2.75,15.56L15.25,15.56Z" stroke="currentColor" stroke-width="1.375" stroke-linejoin="round" /><path fill="none" d="M4.44,6.01L8.22,8.99C8.68,9.34 9.31,9.34 9.77,8.99L13.55,6.01" stroke="currentColor" stroke-width="1.375" stroke-linecap="round" stroke-linejoin="round" />',
  },
  show: {
    viewBox: "0 0 40.0 20.0",
    body: '<path fill="#1d1d1d" d="M10,0.5L30,0.5A9.5,9.5 0,0 1,39.5 10L39.5,10A9.5,9.5 0,0 1,30 19.5L10,19.5A9.5,9.5 0,0 1,0.5 10L0.5,10A9.5,9.5 0,0 1,10 0.5z" stroke="#595b5d" stroke-width="1.0" fill-rule="evenodd" /><path fill="none" d="M15.6764,8.8906l4.3236,-2.7906l4.3236,2.7906" stroke="#ffffff" stroke-width="1.0" stroke-linecap="round" stroke-linejoin="round" fill-rule="evenodd" /><path fill="none" d="M15.6764,13.9488l4.3236,-2.7906l4.3236,2.7906" stroke="#ffffff" stroke-width="1.0" stroke-linecap="round" stroke-linejoin="round" fill-rule="evenodd" />',
  },
  hide: {
    viewBox: "0 0 40.0 20.0",
    body: '<path fill="#1d1d1d" d="M10,0.5L30,0.5A9.5,9.5 0,0 1,39.5 10L39.5,10A9.5,9.5 0,0 1,30 19.5L10,19.5A9.5,9.5 0,0 1,0.5 10L0.5,10A9.5,9.5 0,0 1,10 0.5z" stroke="#595b5d" stroke-width="1.0" fill-rule="evenodd" /><path fill="none" d="M15.6764,11.1582l4.3236,2.7906l4.3236,-2.7906" stroke="#ffffff" stroke-width="1.0" stroke-linecap="round" stroke-linejoin="round" fill-rule="evenodd" /><path fill="none" d="M15.6764,6.1l4.3236,2.7906l4.3236,-2.7906" stroke="#ffffff" stroke-width="1.0" stroke-linecap="round" stroke-linejoin="round" fill-rule="evenodd" />',
  },
  compass: {
    viewBox: "0 0 24.0 24.0",
    body: '<path fill="#ffffff" d="M0,0h24v24h-24z" fill-opacity="0.0" /><path fill="#696969" d="M6.36,19.2L9.36,7.95C9.47,7.54 9.87,7.31 10.28,7.41C10.68,7.52 10.92,7.92 10.81,8.33L7.81,19.58C7.7,19.99 7.11,21.38 6.71,21.27C6.3,21.16 6.25,19.6 6.36,19.2Z" fill-rule="evenodd" /><path fill="#696969" d="M11.61,8.71L14.61,19.59C14.72,19.99 15.12,20.22 15.52,20.11C15.93,20 16.16,19.59 16.05,19.19L13.05,8.34L12.85,7.6L11.41,8L11.61,8.71Z" fill-rule="evenodd" /><path fill="#3083ff" d="M16.81,16.52L15.31,10.89C15.2,10.49 14.79,10.25 14.39,10.36C13.98,10.47 13.75,10.87 13.86,11.28L15.36,16.9L16.46,20.49L17.4,21.65L17.58,20.14L16.81,16.52Z" fill-rule="evenodd" /><path fill="none" d="M9.335,6.648a1.875,1.875 0,1 0,3.75 0a1.875,1.875 0,1 0,-3.75 0z" stroke="#696969" stroke-width="1.493535" stroke-linejoin="round" /><path fill="none" d="M16.51,15.27C16.13,15.51 15.74,15.73 15.33,15.92" stroke="#696969" stroke-width="1.493535" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M10.08,2.14L12.33,2.14M11.21,4.77L11.21,2.14" stroke="#696969" stroke-width="1.120151" stroke-linejoin="round" />',
  },
  protractor: {
    viewBox: "0 0 24.0 24.0",
    body: '<path fill="#ffffff" d="M0,0h24v24h-24z" fill-opacity="0.0" /><path fill="none" d="M12,6C16.55,6 20.25,9.69 20.25,14.25L3.75,14.25C3.75,9.69 7.44,6 12,6Z" stroke="#ffd58c" stroke-width="2.98707" /><path fill="#fda328" d="M1.5,12.75h21v5.25h-21z" /><path fill="none" d="M2.43,13.5L2.43,15.37M3.56,13.5L3.56,14.25M4.68,13.5L4.68,15.37M5.81,13.5L5.81,14.25M6.93,13.5L6.93,15.37M8.06,13.5L8.06,14.25M9.18,13.5L9.18,15.37M10.31,13.5L10.31,14.25M11.43,13.5L11.43,15.37M12.56,13.5L12.56,14.25M13.68,13.5L13.68,15.37M14.81,13.5L14.81,14.25M15.93,13.5L15.93,15.37M17.06,13.5L17.06,14.25M18.18,13.5L18.18,15.37M19.31,13.5L19.31,14.25M20.43,13.5L20.43,15.37M21.56,13.5L21.56,14.25" stroke="#fcfcfe" stroke-width="0.44806" />',
  },
  setSquare: {
    viewBox: "0 0 24.0 24.0",
    body: '<path fill="#ffffff" d="M0,0h24v24h-24z" fill-opacity="0.0" /><path fill="#12ad9b" d="M12,6.69L22.6,17.3L1.39,17.3L12,6.69ZM12,10.93L16.5,15.44L7.49,15.44L12,10.93Z" fill-rule="evenodd" /><path fill="none" d="M22.6,17.3L1.39,17.3L12,6.69L22.6,17.3ZM16.5,15.44L7.49,15.44L12,10.93L16.5,15.44Z" stroke="#000000" stroke-width="0.746767" stroke-opacity="0.0" /><path fill="none" d="M11.46,7.76L12.26,8.55M10.67,8.55L11.2,9.08M9.87,9.35L10.67,10.14M9.08,10.14L9.61,10.67M8.28,10.94L9.08,11.73M7.49,11.73L8.02,12.26M6.69,12.53L7.49,13.32M5.9,13.32L6.43,13.85M5.1,14.12L5.9,14.91M4.31,14.92L4.84,15.45M3.51,15.71L4.31,16.51" stroke="#fcfcfe" stroke-width="0.44806" /><path fill="none" d="M13.59,8.82L12.79,9.61M14.38,9.61L13.85,10.14M15.18,10.41L14.38,11.2M15.97,11.2L15.44,11.73M16.77,12L15.97,12.79M17.56,12.79L17.03,13.32M18.36,13.59L17.56,14.38M18.89,14.12L18.36,14.65M19.68,14.91L18.89,15.71" stroke="#fcfcfe" stroke-width="0.44806" />',
  },
  resources: {
    viewBox: "0 0 24.0 24.0",
    body: '<path fill="none" d="M5.09,12.07L5.1,16.47C5.1,19.94 7.9,21.64 11.38,21.64L12.71,21.64C16.18,21.64 19.02,19.94 19.02,16.47L19,11.79" stroke="#010101" stroke-width="1.65" stroke-linecap="round" /><path fill="none" d="M22.54,8.69L22.54,13.29" stroke="#010101" stroke-width="1.65" stroke-linecap="round" /><path fill="none" d="M12.81,15.87C12.34,16.22 11.7,16.24 11.21,15.92L1.76,9.78C1.44,9.57 1.35,9.14 1.56,8.82C1.61,8.73 1.69,8.66 1.78,8.6L11.66,2.46C11.88,2.32 12.17,2.32 12.39,2.46L22.45,8.62L12.81,15.87Z" stroke="#010101" stroke-width="1.65" stroke-linejoin="round" />',
  },
  aerial: {
    viewBox: "0 0 28 28",
    body: '<path fill="none" d="M3.3,4.37L3.3,20.41L10.25,23.62L17.74,20.41L24.69,23.62L24.69,7.58L17.74,4.37L10.25,7.58L3.3,4.37Z" stroke="currentColor" stroke-width="1.925" stroke-linejoin="round" /><path fill="none" d="M17.74,4.37L17.74,20.41" stroke="currentColor" stroke-width="1.925" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M10.25,7.58L10.25,23.62" stroke="currentColor" stroke-width="1.925" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M6.78,5.97L10.25,7.58L17.74,4.37L21.21,5.97" stroke="currentColor" stroke-width="1.925" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M6.78,22.01L10.25,23.62L17.74,20.41L21.21,22.01" stroke="currentColor" stroke-width="1.9604" stroke-linecap="round" stroke-linejoin="round" />',
  },
  penBodyItalic: {
    viewBox: "0 0 18.344 18.344",
    body: '<path fill="none" d="M16.72,5.74C17.01,5.45 17.21,5.09 17.3,4.69L17.32,4.6C17.47,3.92 17.29,3.21 16.84,2.69L16.28,2.05L15.64,1.5C15.12,1.04 14.41,0.86 13.74,1.01L13.65,1.04C13.25,1.13 12.88,1.33 12.59,1.62L2.17,12.04C1.89,12.31 1.7,12.65 1.6,13.02L1.02,15.25C0.86,15.83 1.03,16.45 1.46,16.88C1.88,17.3 2.5,17.47 3.09,17.32L5.31,16.73C5.68,16.63 6.02,16.44 6.29,16.17L16.72,5.74Z" stroke="currentColor" stroke-width="1.93" />',
  },
  penThinHead: {
    viewBox: "0 0 4.332 4.3319",
    body: '<path fill="#d71e1e" d="M0.67,3.66C1.39,4.38 2.4,4.54 2.92,4.02L4.15,2.79C4.46,2.48 4.35,1.96 3.94,1.8C3.3,1.54 2.78,1.03 2.53,0.38C2.37,-0.03 1.84,-0.14 1.53,0.17L0.3,1.41C-0.22,1.93 -0.06,2.93 0.67,3.66Z" fill-rule="evenodd" /><path fill="#ffffff" d="M0.67,3.66C1.39,4.38 2.4,4.54 2.92,4.02L4.15,2.79C4.46,2.48 4.35,1.96 3.94,1.8C3.3,1.54 2.78,1.03 2.53,0.38C2.37,-0.03 1.84,-0.14 1.53,0.17L0.3,1.41C-0.22,1.93 -0.06,2.93 0.67,3.66ZM4.01,2.65L2.77,3.88C2.75,3.91 2.72,3.93 2.69,3.95C2.61,4.02 2.51,4.06 2.4,4.09C2.24,4.13 2.08,4.14 1.9,4.11C1.71,4.08 1.53,4.01 1.34,3.92C1.15,3.81 0.97,3.68 0.81,3.52C0.64,3.35 0.51,3.17 0.41,2.98C0.31,2.79 0.24,2.61 0.21,2.42C0.18,2.24 0.19,2.08 0.23,1.93C0.26,1.81 0.31,1.71 0.37,1.63C0.39,1.6 0.42,1.57 0.44,1.55L1.67,0.31C1.71,0.28 1.74,0.26 1.78,0.24C1.8,0.23 1.83,0.22 1.85,0.21C1.88,0.2 1.9,0.2 1.93,0.2C1.97,0.19 2.01,0.2 2.04,0.2C2.08,0.21 2.12,0.22 2.15,0.24C2.18,0.25 2.2,0.27 2.22,0.29C2.24,0.3 2.26,0.32 2.27,0.34C2.3,0.37 2.32,0.41 2.34,0.45C2.41,0.63 2.49,0.79 2.6,0.95C2.7,1.1 2.81,1.24 2.95,1.38C3.08,1.51 3.22,1.63 3.38,1.73C3.53,1.83 3.7,1.91 3.87,1.98C3.91,2 3.95,2.02 3.98,2.05C4,2.06 4.02,2.08 4.04,2.1C4.05,2.12 4.07,2.15 4.08,2.17C4.1,2.2 4.11,2.24 4.12,2.28C4.13,2.32 4.13,2.35 4.13,2.39C4.12,2.42 4.12,2.45 4.11,2.47C4.1,2.5 4.1,2.52 4.08,2.54C4.06,2.58 4.04,2.62 4.01,2.65Z" fill-rule="evenodd" />',
  },
  penThickHead: {
    viewBox: "0 0 6.0195 6.0192",
    body: '<path fill="#26c255" d="M0.23,1.65C-0.15,2.03 -0.06,2.68 0.42,2.94C1.53,3.56 2.45,4.48 3.07,5.59C3.33,6.07 3.98,6.16 4.36,5.77L5.36,4.77C6.34,3.8 6.2,2.08 5.07,0.94C3.93,-0.2 2.21,-0.33 1.24,0.65L0.23,1.65Z" fill-rule="evenodd" /><path fill="#ffffff" d="M0.23,1.65C-0.15,2.03 -0.06,2.68 0.42,2.94C1.53,3.56 2.45,4.48 3.07,5.59C3.33,6.07 3.98,6.16 4.36,5.77L5.36,4.77C6.34,3.8 6.2,2.08 5.07,0.94C3.93,-0.2 2.21,-0.33 1.24,0.65L0.23,1.65ZM5.45,4.35C5.39,4.45 5.31,4.54 5.22,4.63L4.22,5.63C4.18,5.68 4.13,5.71 4.08,5.74C4.05,5.76 4.01,5.77 3.97,5.78C3.93,5.8 3.89,5.81 3.85,5.81C3.8,5.82 3.75,5.82 3.7,5.81C3.64,5.8 3.59,5.79 3.54,5.77C3.51,5.75 3.47,5.73 3.44,5.71C3.4,5.69 3.37,5.66 3.35,5.64C3.3,5.59 3.27,5.55 3.24,5.5C3.08,5.21 2.9,4.94 2.71,4.68C2.51,4.42 2.3,4.17 2.07,3.94C1.84,3.71 1.59,3.5 1.33,3.3C1.07,3.11 0.8,2.93 0.51,2.77C0.46,2.74 0.41,2.7 0.37,2.66C0.35,2.64 0.32,2.61 0.3,2.57C0.28,2.54 0.26,2.5 0.24,2.46C0.22,2.42 0.21,2.37 0.2,2.31C0.19,2.26 0.19,2.21 0.2,2.16C0.2,2.12 0.21,2.08 0.22,2.04C0.24,2 0.25,1.96 0.27,1.93C0.3,1.88 0.33,1.83 0.38,1.79L1.38,0.79C1.46,0.7 1.56,0.62 1.66,0.56C1.81,0.45 1.97,0.37 2.15,0.31C2.18,0.3 2.21,0.29 2.24,0.28C2.5,0.21 2.78,0.18 3.07,0.2C3.12,0.21 3.16,0.21 3.2,0.21C3.48,0.25 3.76,0.33 4.04,0.46C4.12,0.5 4.2,0.54 4.27,0.58C4.51,0.72 4.73,0.89 4.92,1.09C5.12,1.28 5.29,1.5 5.43,1.74C5.47,1.81 5.51,1.89 5.55,1.97C5.68,2.25 5.76,2.53 5.79,2.81C5.8,2.85 5.8,2.89 5.81,2.94C5.83,3.23 5.8,3.51 5.72,3.77C5.72,3.8 5.71,3.83 5.7,3.86C5.64,4.04 5.56,4.2 5.45,4.35Z" fill-rule="evenodd" />',
  },
  backTo: {
    viewBox: "0 0 16 16",
    body: '<path fill="#ffffff" d="M0,0h16v16h-16z" fill-opacity="0" /><path fill="none" d="M6.75,2.25L4.25,4.75L6.75,7.25" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M4.75,4.75L9.41,4.75C11.7,4.75 13.65,6.69 13.74,9.07C13.84,11.59 11.83,13.75 9.41,13.75L4.74,13.75" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M2.25,2.75L2.25,6.75" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" />',
  },
  image: {
    viewBox: "0 0 24 24",
    body: '<path fill="#ffffff" d="M0,0h24v24h-24z" fill-opacity="0" /><path fill="none" d="M18.75,3C19.99,3 21,4 21,5.25L21,18.75C21,19.99 19.99,21 18.75,21L5.25,21C4,21 3,19.99 3,18.75L3,5.25C3,4 4,3 5.25,3L18.75,3Z" stroke="currentColor" stroke-width="1.65" /><path fill="none" d="M8.25,8.25m-2.25,0a2.25,2.25 0,1 1,4.5 0a2.25,2.25 0,1 1,-4.5 0" stroke="currentColor" stroke-width="1.65" /><path fill="none" d="M9,21L13.79,12.6C14.34,11.63 15.72,11.59 16.34,12.51L21,19.5" stroke="currentColor" stroke-width="1.65" />',
  },
  rollcall: {
    viewBox: "0 0 24 24",
    body: '<path d="M5 3h14v18H5zM8 7h2m3 0h3M8 12h2m3 0h3M8 17h2m3 0h3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  },
  sticky: {
    viewBox: "0 0 24 24",
    body: '<path fill="none" d="M18.75,3C19.99,3 21,4 21,5.25L21,9L21,13.37C21,13.45 20.96,13.53 20.91,13.58L13.58,20.91C13.53,20.96 13.45,21 13.37,21L9,21L5.25,21C4,21 3,19.99 3,18.75L3,5.25C3,4 4,3 5.25,3L18.75,3Z" stroke="currentColor" stroke-width="1.65" /><path fill="none" d="M21,13.5L15.75,13.5C14.5,13.5 13.5,14.5 13.5,15.75L13.5,21" stroke="currentColor" stroke-width="1.65" />',
  },
  period: {
    viewBox: "0 0 24 24",
    body: '<path fill="none" d="M12.5,12.55L15,7.05" stroke="currentColor" stroke-width="1" /><path fill="none" d="M12.5,12.55L15,17.05" stroke="currentColor" stroke-width="1" /><path fill="none" d="M7,12.04L12.5,12.54" stroke="currentColor" stroke-width="1" /><path fill="currentColor" d="M10,12.051a3,3 0,1 0,6 0a3,3 0,1 0,-6 0z" /><path fill="currentColor" d="M15,7.051m-1.5,0a1.5,1.5 0,1 1,3 0a1.5,1.5 0,1 1,-3 0" /><path fill="currentColor" d="M7.5,12.051m-1.5,0a1.5,1.5 0,1 1,3 0a1.5,1.5 0,1 1,-3 0" /><path fill="currentColor" d="M15,17.051m-1.5,0a1.5,1.5 0,1 1,3 0a1.5,1.5 0,1 1,-3 0" /><path fill="none" d="M5.25,3L18.75,3A2.25,2.25 0,0 1,21 5.25L21,18.75A2.25,2.25 0,0 1,18.75 21L5.25,21A2.25,2.25 0,0 1,3 18.75L3,5.25A2.25,2.25 0,0 1,5.25 3z" stroke="currentColor" stroke-width="1.65" />',
  },
  subject: {
    viewBox: "0 0 24 24",
    body: '<path fill="none" d="M5.09,12.07L5.1,16.47C5.1,19.94 7.9,21.64 11.38,21.64L12.71,21.64C16.18,21.64 19.02,19.94 19.02,16.47L19,11.79" stroke="#010101" stroke-width="1.65" stroke-linecap="round" /><path fill="none" d="M22.54,8.69L22.54,13.29" stroke="#010101" stroke-width="1.65" stroke-linecap="round" /><path fill="none" d="M12.81,15.87C12.34,16.22 11.7,16.24 11.21,15.92L1.76,9.78C1.44,9.57 1.35,9.14 1.56,8.82C1.61,8.73 1.69,8.66 1.78,8.6L11.66,2.46C11.88,2.32 12.17,2.32 12.39,2.46L22.45,8.62L12.81,15.87Z" stroke="#010101" stroke-width="1.65" stroke-linejoin="round" />',
  },
  questions: {
    viewBox: "0 0 20 20",
    body: '<path fill="none" d="M17.17,8.24L17.17,4.12C17.17,3.08 16.33,2.25 15.3,2.25L4.84,2.25C3.8,2.25 2.96,3.08 2.96,4.12L2.96,15.87C2.96,16.91 3.8,17.75 4.84,17.75L8.59,17.74" stroke="#010101" stroke-width="1.375" stroke-linecap="round" /><path fill="none" d="M6.84,6.12L13.3,6.12M6.84,9.99L10.67,9.99" stroke="#010101" stroke-width="1.375" /><path fill="none" d="M15.91,10.85C16.34,10.41 17.05,10.41 17.49,10.85C17.92,11.28 17.92,11.99 17.49,12.43L12.75,17.16L10.78,17.56L11.17,15.58L15.91,10.85Z" stroke="#010101" stroke-width="1.375" stroke-linejoin="round" />',
  },
  eraseChoose: {
    viewBox: "0 0 28 28",
    body: '<path fill="#ffffff" d="M-0.999,0h28v28h-28z" fill-opacity="0" /><path fill="none" d="M22.88,15.33C23.22,15.67 23.22,16.22 22.88,16.56L16.93,22.46L16.02,23.37C14.51,24.87 12.06,24.87 10.55,23.37L6.91,19.75C6.4,19.25 6.4,18.44 6.91,17.94L9.64,15.23L15.29,9.61C15.8,9.11 16.61,9.11 17.12,9.61L22.88,15.33ZM16.93,22.46L9.64,15.23" stroke="currentColor" stroke-width="1.925" /><path fill="currentColor" d="M5.12,25.31L12.12,25.31L12.12,23.38L5.12,23.38Q4.78,23.38 4.48,23.26Q4.19,23.14 3.95,22.9Q3.7,22.65 3.58,22.36Q3.46,22.07 3.46,21.72L3.46,6.12Q3.46,5.78 3.58,5.48Q3.7,5.19 3.95,4.94Q4.19,4.7 4.48,4.58Q4.78,4.46 5.12,4.46L20.87,4.46Q21.22,4.46 21.51,4.58Q21.8,4.7 22.05,4.94Q22.29,5.19 22.41,5.48Q22.53,5.78 22.53,6.12L22.53,15.66C22.53,16.2 22.96,16.62 23.5,16.62C24.04,16.62 24.46,16.2 24.46,15.66L24.46,6.12Q24.46,4.33 23.56,3.43Q22.67,2.53 20.87,2.53L5.12,2.53Q3.33,2.53 2.43,3.43Q1.53,4.33 1.53,6.12L1.53,21.72Q1.53,22.46 1.8,23.1Q2.06,23.73 2.58,24.26Q3.11,24.78 3.74,25.05Q4.38,25.31 5.12,25.31Z" fill-rule="evenodd" />',
  },
  eraseSize: {
    viewBox: "0 0 16 16",
    body: '<path fill="none" d="M11.5,9.75L8.24,6.49C8.11,6.36 7.88,6.36 7.75,6.49L4.5,9.75" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" />',
  },
  eraseDirection: {
    viewBox: "0 0 14 14",
    body: '<path fill="none" d="M6.48,2.62L10.54,6.69C10.71,6.86 10.71,7.13 10.54,7.3L6.48,11.37" stroke="currentColor" stroke-width="1.05" stroke-linecap="round" stroke-linejoin="round" /><path fill="none" d="M1.14,2.62L5.21,6.69C5.38,6.86 5.38,7.13 5.21,7.3L1.14,11.37" stroke="currentColor" stroke-width="1.05" stroke-linecap="round" stroke-linejoin="round" />',
  },
  penCommonBody: {
    viewBox: "0 0 32 21",
    body: commonPenBody,
  },
  penBrushBody: {
    viewBox: "0 0 32 21",
    body: `${commonPenBody}<path fill="#fff" d="M12 11q2-6 8-7-1 5-8 7Z"/>`,
  },
  penDashedBody: {
    viewBox: "0 0 32 21",
    body: `${commonPenBody}<path d="m12 11 8-7" stroke="#fff" stroke-width="1.5" stroke-dasharray="2 1"/>`,
  },
  penMarkerBody: {
    viewBox: "0 0 32 21",
    body: `${commonPenBody}<path d="m12 10 7-5" stroke="#fff" stroke-width="3"/>`,
  },
  penRainbowBody: {
    viewBox: "0 0 32 21",
    body: `${commonPenBody}<path d="M12 11q4-11 8 0" fill="none" stroke="#ff9850"/><path d="M14 11q2-6 4 0" fill="none" stroke="#80ddff"/>`,
  },
  penTextBody: {
    viewBox: "0 0 32 21",
    body: `${commonPenBody}<path fill="none" d="M18.62,4.12C19.03,4.12 19.37,4.45 19.37,4.87L19.37,10.12C19.37,10.53 19.03,10.87 18.62,10.87L13.37,10.87C12.96,10.87 12.62,10.53 12.62,10.12L12.62,4.87C12.62,4.45 12.96,4.12 13.37,4.12L18.62,4.12Z" stroke="#fcfcfe" stroke-width="0.75" /><path fill="#fcfcfe" d="M15.21,9.11L15.21,8.68L15.46,8.66C15.48,8.65 15.49,8.65 15.51,8.65L15.59,8.63L15.6,8.54L15.61,8.43L15.61,6.54L15.46,6.54C15.33,6.55 15.24,6.57 15.21,6.6C15.17,6.63 15.12,6.74 15.09,6.92L15.06,7.07L14.61,7.07L14.65,5.99L17.35,5.99L17.39,7.07L16.95,7.07L16.89,6.83C16.85,6.7 16.82,6.62 16.79,6.59C16.76,6.57 16.64,6.54 16.44,6.54L16.39,6.54L16.39,8.47L16.4,8.55L16.4,8.62C16.4,8.63 16.4,8.63 16.4,8.63L16.41,8.63C16.44,8.64 16.52,8.66 16.62,8.66L16.8,8.68L16.8,9.11L15.21,9.11Z" fill-rule="nonZero" />`,
  },
  penCalculationBody: {
    viewBox: "0 0 32 21",
    body: `${commonPenBody}<path d="M12.5 5.5h3m-1.5-1.5v3m3-2.5 2 2m0-2-2 2m-4 4h3m2-.75h2m-2 1.5h2" fill="none" stroke="#fcfcfe" stroke-width=".75" stroke-linecap="round"/>`,
  },
  penLanguageBody: {
    viewBox: "0 0 32 21",
    body: `${commonPenBody}<path d="M12 5h5m-2.5-1.5V5m1.5 0c-.5 2.1-2 3.6-4 4.5m1-3.2c.7 1.2 1.4 1.9 2.6 2.5m.5 3 2-4.5 2 4.5m-3.2-1.5h2.4" fill="none" stroke="#fcfcfe" stroke-width=".75" stroke-linecap="round" stroke-linejoin="round"/>`,
  },
  penFunctionBody: {
    viewBox: "0 0 32 21",
    body: `${commonPenBody}<path d="M16.5 4q-1.9-1-2.3 1.4l-.8 5q-.3 1.8-1.8 1M12.4 7h3.4m.6-.5 3.6 4m0-4-3.6 4" fill="none" stroke="#fcfcfe" stroke-width="1.3" stroke-linecap="round"/>`,
  },
  penShapeBody: {
    viewBox: "0 0 32 21",
    body: '<path fill="#c4c4c4" d="M0,0h32v21h-32z" fill-opacity="0" /><path fill="#0091ff" d="M11.5,0L20.5,0C21.32,0 22,0.68 22,1.53L22,16.46C22,17.31 21.32,18 20.5,18L11.5,18C10.67,18 10,17.31 10,16.46L10,1.53C10,0.68 10.67,0 11.5,0Z" fill-rule="evenodd" /><path fill="#010101" d="M11.5,0L20.5,0C21.32,0 22,0.66 22,1.49L22,16.5C22,17.33 21.32,18 20.5,18L11.5,18C10.67,18 10,17.33 10,16.5L10,1.49C10,0.66 10.67,0 11.5,0Z" fill-rule="evenodd" /><path fill="#fcfcfe" d="M10,15.11L22,15.11L22,15.86L10,15.86L10,15.11Z" fill-rule="evenodd" /><path fill="none" d="M16.27,10.97L13.77,10.97C13.36,10.97 13.02,10.64 13.02,10.22L13.02,5.72C13.02,5.31 13.36,4.97 13.77,4.97L18.27,4.97C18.69,4.97 19.02,5.31 19.02,5.72L19.02,8.22" stroke="#fcfcfe" stroke-width="0.75" /><path fill="none" d="M17.9,11.72C16.86,11.72 16.02,10.88 16.02,9.85C16.02,8.81 16.86,7.97 17.9,7.97C18.93,7.97 19.77,8.81 19.77,9.85C19.77,10.88 18.93,11.72 17.9,11.72Z" stroke="#fcfcfe" stroke-width="0.75" />',
  },
  penLaserBody: {
    viewBox: "0 0 32 21",
    body: '<path fill="#c4c4c4" d="M0,0h32v21h-32z" fill-opacity="0" /><path fill="#010101" d="M11.5,0L20.5,0C21.32,0 22,0.68 22,1.53L22,16.46C22,17.31 21.32,18 20.5,18L11.5,18C10.67,18 10,17.31 10,16.46L10,1.53C10,0.68 10.67,0 11.5,0Z" fill-rule="evenodd" /><path fill="#fcfcfe" d="M10,14.43L22,14.43L22,15.18L10,15.18L10,14.43Z" fill-rule="evenodd" /><path fill="#fcfcfe" d="M16,4.751L16,4.751A2,2 0,0 1,18 6.751L18,9.751A2,2 0,0 1,16 11.751L16,11.751A2,2 0,0 1,14 9.751L14,6.751A2,2 0,0 1,16 4.751z" /><path fill="#010101" d="M16,8.251L16,8.251A1.5,1.5 0,0 1,17.5 9.751L17.5,9.751A1.5,1.5 0,0 1,16 11.251L16,11.251A1.5,1.5 0,0 1,14.5 9.751L14.5,9.751A1.5,1.5 0,0 1,16 8.251z" />',
  },
  penMagicBody: {
    viewBox: "0 0 32 21",
    body: '<path fill="#c4c4c4" d="M0,0h32v21h-32z" fill-opacity="0" /><path fill="#010101" d="M11.5,0L20.5,0C21.32,0 22,0.68 22,1.53L22,16.46C22,17.31 21.32,18 20.5,18L11.5,18C10.67,18 10,17.31 10,16.46L10,1.53C10,0.68 10.67,0 11.5,0Z" fill-rule="evenodd" /><path fill="#ffffff" d="M11,2.75h10v10h-10z" fill-opacity="0" /><path fill="none" d="M15.82,5.96C15.64,6.12 15.38,6.14 15.18,6.02L14.8,5.81C14.19,5.45 13.49,6.09 13.78,6.72L13.95,7.12C14.05,7.34 14,7.6 13.82,7.76L13.49,8.05C12.97,8.52 13.36,9.38 14.05,9.31L14.49,9.26C14.73,9.24 14.95,9.37 15.05,9.59L15.23,9.99C15.51,10.63 16.45,10.53 16.6,9.84L16.69,9.42C16.74,9.18 16.93,9.01 17.17,8.98L17.6,8.94C18.3,8.86 18.5,7.94 17.89,7.59L17.51,7.37C17.3,7.25 17.2,7.01 17.25,6.78L17.34,6.35C17.48,5.67 16.67,5.19 16.15,5.66L15.82,5.96Z" stroke="#ffffff" stroke-width="0.75" /><path fill="#ffffff" d="M13.71,12L15.11,9.58L14.46,9.2L13.06,11.63C12.96,11.81 13.02,12.03 13.2,12.14C13.38,12.24 13.61,12.18 13.71,12Z" fill-rule="evenodd" /><path fill="#ffffff" d="M18.66,5.43L18.86,5.85C18.86,5.86 18.87,5.87 18.88,5.88C18.89,5.89 18.9,5.89 18.92,5.89C18.93,5.89 18.94,5.89 18.95,5.88C18.97,5.87 18.97,5.86 18.98,5.85L19.17,5.43C19.18,5.41 19.19,5.4 19.21,5.39L19.63,5.2C19.64,5.2 19.65,5.19 19.66,5.18C19.67,5.17 19.67,5.15 19.67,5.14C19.67,5.13 19.67,5.11 19.66,5.1C19.65,5.09 19.64,5.08 19.63,5.08L19.21,4.89C19.19,4.88 19.18,4.87 19.17,4.85L18.98,4.43C18.97,4.42 18.97,4.41 18.95,4.4C18.94,4.39 18.93,4.39 18.92,4.39C18.9,4.39 18.89,4.39 18.88,4.4C18.87,4.41 18.86,4.42 18.86,4.43L18.66,4.85C18.66,4.87 18.64,4.88 18.63,4.89L18.21,5.08C18.19,5.08 18.18,5.09 18.18,5.1C18.17,5.11 18.17,5.13 18.17,5.14C18.17,5.15 18.17,5.17 18.18,5.18C18.18,5.19 18.19,5.2 18.21,5.2L18.63,5.39C18.64,5.4 18.66,5.41 18.66,5.43ZM14.99,4.36L15.13,4.67C15.13,4.68 15.14,4.69 15.15,4.7C15.17,4.71 15.18,4.71 15.19,4.71C15.2,4.71 15.22,4.71 15.23,4.7C15.24,4.69 15.25,4.68 15.25,4.67L15.39,4.36C15.4,4.35 15.41,4.34 15.43,4.33L15.73,4.19C15.75,4.18 15.76,4.18 15.76,4.16C15.77,4.15 15.77,4.14 15.77,4.13C15.77,4.11 15.77,4.1 15.76,4.09C15.76,4.08 15.75,4.07 15.73,4.07L15.43,3.93C15.41,3.92 15.4,3.91 15.39,3.89L15.25,3.59C15.25,3.57 15.24,3.56 15.23,3.56C15.22,3.55 15.2,3.55 15.19,3.55C15.18,3.55 15.17,3.55 15.15,3.56C15.14,3.56 15.14,3.57 15.13,3.59L14.99,3.89C14.98,3.91 14.97,3.92 14.96,3.93L14.65,4.07C14.64,4.07 14.63,4.08 14.62,4.09C14.61,4.1 14.61,4.11 14.61,4.13C14.61,4.14 14.61,4.15 14.62,4.16C14.63,4.18 14.64,4.18 14.65,4.19L14.96,4.33C14.97,4.34 14.98,4.35 14.99,4.36ZM19.39,9.1L19.53,9.41C19.53,9.42 19.54,9.43 19.55,9.44C19.57,9.44 19.58,9.45 19.59,9.45C19.6,9.45 19.62,9.44 19.63,9.44C19.64,9.43 19.65,9.42 19.65,9.41L19.79,9.1C19.8,9.08 19.81,9.07 19.83,9.07L20.13,8.93C20.14,8.92 20.15,8.91 20.16,8.9C20.17,8.89 20.17,8.88 20.17,8.87C20.17,8.85 20.17,8.84 20.16,8.83C20.15,8.82 20.14,8.81 20.13,8.8L19.83,8.67C19.81,8.66 19.8,8.65 19.79,8.63L19.65,8.32C19.65,8.31 19.64,8.3 19.63,8.3C19.62,8.29 19.6,8.28 19.59,8.28C19.58,8.28 19.57,8.29 19.55,8.3C19.54,8.3 19.53,8.31 19.53,8.32L19.39,8.63C19.38,8.65 19.37,8.66 19.36,8.67L19.05,8.8C19.04,8.81 19.03,8.82 19.02,8.83C19.01,8.84 19.01,8.85 19.01,8.87C19.01,8.88 19.01,8.89 19.02,8.9C19.03,8.91 19.04,8.92 19.05,8.93L19.36,9.07C19.37,9.07 19.38,9.08 19.39,9.1Z" fill-rule="nonZero" /><path fill="#fcfcfe" d="M10,14.43L22,14.43L22,15.18L10,15.18L10,14.43Z" fill-rule="evenodd" />',
  },
  penNormalNib: {
    viewBox: "0 0 32 11",
    body: '<g><defs><clipPath id="icon_pen_nip_normal-0"><path d="M0,0h32v11h-32z" /></clipPath></defs><path fill="currentColor" d="M11.42,12.27L20.57,12.27L16.68,3.32C16.52,2.94 16.08,2.77 15.7,2.93C15.52,3.01 15.38,3.15 15.31,3.32L11.42,12.27Z" fill-rule="evenodd" clip-path="url(#icon_pen_nip_normal-0)" /></g>',
  },
  penInkNib: {
    viewBox: "0 0 32 11",
    body: '<g><defs><clipPath id="icon_pen_nip_ink-0"><path d="M0,0h32v11h-32z" /></clipPath></defs><path fill="currentColor" d="M15.99,2.87C16.27,2.87 16.5,3.1 16.5,3.38C16.5,3.53 16.43,3.67 16.32,3.76L20.4,8.98L20.4,13.57L11.58,13.57L11.58,8.98L15.67,3.76C15.56,3.67 15.49,3.53 15.49,3.38C15.49,3.1 15.72,2.87 15.99,2.87ZM15.99,5.68C15.85,5.68 15.73,5.8 15.73,5.94L15.73,8.1C15.51,8.2 15.36,8.42 15.36,8.67C15.36,9.03 15.64,9.31 15.99,9.31C16.35,9.31 16.63,9.03 16.63,8.67C16.63,8.42 16.48,8.2 16.26,8.1L16.26,5.94L16.25,5.89C16.23,5.77 16.12,5.68 15.99,5.68Z" fill-rule="evenodd" clip-path="url(#icon_pen_nip_ink-0)" /></g>',
  },
  penMarkerNib: {
    viewBox: "0 0 32 11",
    body: '<g><defs><clipPath id="icon_pen_nip_marker-0"><path d="M0,0h32v11h-32z" /></clipPath></defs><path fill="currentColor" d="M12.25,11.69L19.75,11.69L19.75,2.87L12.25,6.02L12.25,11.69Z" fill-rule="evenodd" clip-path="url(#icon_pen_nip_marker-0)" /></g>',
  },
  penLaserNib: {
    viewBox: "0 0 32 11",
    body: '<g><defs><clipPath id="icon_pen_nip_laser-0"><path d="M0,0h32v11h-32z" /></clipPath></defs><path fill="#fe3c30" d="M12.75,11.68L19.25,11.68L19.25,9.26C19.25,7.47 17.79,6.01 16,6.01C14.2,6.01 12.75,7.47 12.75,9.26L12.75,11.68Z" fill-rule="evenodd" clip-path="url(#icon_pen_nip_laser-0)" /><path fill="none" d="M20,3.37L19,5.37" stroke="#fe3c30" stroke-width="1" stroke-linecap="round" clip-path="url(#icon_pen_nip_laser-0)" /><path fill="none" d="M12,3.37L13,5.37" stroke="#fe3c30" stroke-width="1" stroke-linecap="round" clip-path="url(#icon_pen_nip_laser-0)" /><path fill="none" d="M16,2.87L16,4.87" stroke="#fe3c30" stroke-width="1" stroke-linecap="round" clip-path="url(#icon_pen_nip_laser-0)" /></g>',
  },
  penMagicNib: {
    viewBox: "0 0 32 11",
    body: '<g><defs><clipPath id="icon_pen_nip_magic-0"><path d="M0,0h32v11h-32z" /></clipPath></defs><path fill="#0091ff" d="M11.79,11.61L20.17,11.61L16.66,3.3C16.49,2.93 16.04,2.76 15.66,2.94C15.5,3.01 15.37,3.14 15.3,3.3L11.79,11.61Z" fill-rule="evenodd" clip-path="url(#icon_pen_nip_magic-0)" /></g><g><defs><clipPath id="icon_pen_nip_magic-1"><path d="M0,0h32v11h-32z" /></clipPath></defs><path fill="#0091ff" d="M13.18,5.12L12.85,4.86L12.38,4.86C12.38,4.84 12.3,4.74 12.31,4.72L12.57,4.4L12.57,3.92C12.58,3.93 12.69,3.84 12.7,3.85L13.03,4.12L13.5,4.11C13.5,4.13 13.58,4.24 13.57,4.25L13.31,4.58L13.31,5.05C13.31,5.07 13.19,5.1 13.18,5.12ZM16.98,1.8L16.53,1.44L15.9,1.45C15.9,1.43 15.82,1.32 15.83,1.31L16.19,0.86L16.18,0.23C16.19,0.23 16.3,0.15 16.31,0.16L16.76,0.52L17.4,0.51C17.39,0.53 17.48,0.64 17.46,0.65L17.11,1.1L17.11,1.73C17.11,1.75 16.99,1.78 16.98,1.8ZM19.6,6.78L19.27,6.52L18.8,6.52C18.8,6.5 18.72,6.4 18.73,6.38L18.99,6.06L18.99,5.58C19,5.59 19.11,5.51 19.12,5.52L19.45,5.78L19.92,5.77C19.92,5.79 20,5.9 19.99,5.91L19.73,6.24L19.73,6.71C19.73,6.73 19.6,6.77 19.6,6.78Z" fill-rule="evenodd" clip-path="url(#icon_pen_nip_magic-1)" /></g>',
  },
} as const;
