const units = ["B", "KB", "MB", "GB", "TB", "PB"];

export function formatBytes(bytes: number) {
  let index = 0;
  while (bytes >= 1000 && index < units.length - 1) {
    bytes /= 1000;
    index++;
  }
  return `${Number(bytes.toFixed(1))} ${units[index]}`;
}
