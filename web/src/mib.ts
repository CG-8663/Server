// Machine and VM memory. Under 1024 stays MiB. Above that is GiB to two decimals. Not a file size.
export const mib = (mb: number) => (mb >= 1024 ? `${Math.round((mb / 1024) * 100) / 100} GiB` : `${mb} MiB`)
