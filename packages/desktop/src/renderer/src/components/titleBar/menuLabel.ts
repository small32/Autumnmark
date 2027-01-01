export const displayLabel = (label: string): string =>
  label.replace(/\(&.\)/g, '').replace(/&&|&/g, marker => marker === '&&' ? '&' : '')
