function resourceChannels(sample) {
  const channels = [];
  const add = (device, label, metric, value) => channels.push({ device, label, metric, value });
  for (const d of sample?.disks || []) for (const metric of ['readBytesPerSecond', 'writeBytesPerSecond', 'busyPercent']) add('disk:' + d.device, d.device, metric, d[metric]);
  for (const n of sample?.networks || []) for (const metric of ['receiveBytesPerSecond', 'transmitBytesPerSecond']) add('network:' + n.device, n.device, metric, n[metric]);
  for (const m of sample?.filesystems || []) {
    add('mount:' + m.mount, m.mount, 'diskUsedPercent', m.percent);
    add('mount:' + m.mount, m.mount, 'availableBytes', m.available);
  }
  for (const m of sample?.inodes || []) add('mount:' + m.mount, m.mount, 'inodeUsedPercent', m.percent);
  return channels;
}
module.exports = { resourceChannels };
