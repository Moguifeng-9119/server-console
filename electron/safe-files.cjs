const crypto = require('node:crypto');

const { verifiedOffset, verifiedRemoteOffset, remoteStat, assertActive } = require('./resume-verifier.cjs');

function uploadPart(remotePath, taskId) {
  const tag = crypto.createHash('sha256').update(String(taskId)).digest('hex').slice(0, 16);
  return `${remotePath}.scpart-${tag}`;
}

async function commitUpload(sftp, staged, target) {
  const run = (rename) => new Promise((resolve, reject) => rename(staged, target, (error) => error ? reject(error) : resolve()));
  if (typeof sftp.ext_openssh_rename === 'function') {
    try { await run(sftp.ext_openssh_rename.bind(sftp)); return; }
    catch (error) { if (error.code !== 8 && !/not support|unsupported/i.test(error.message)) throw error; }
  }
  await run(sftp.rename.bind(sftp));
}

const remoteExists = (sftp, file) => new Promise((resolve, reject) => {
  sftp.lstat(file, (error) => {
    if (!error) resolve(true);
    else if (error.code === 2 || error.code === 'ENOENT') resolve(false);
    else reject(error);
  });
});

async function commitIfMissing(sftp, staged, target) {
  // SFTP v3 RENAME must fail if the destination appeared during the copy.
  // OpenSSH's POSIX extension would overwrite it.
  try {
    await new Promise((resolve, reject) => sftp.rename(staged, target, (e) => e ? reject(e) : resolve()));
  } catch (error) {
    if (!await remoteExists(sftp, target)) throw error;
    await new Promise((resolve, reject) => sftp.unlink(staged, (e) => e && e.code !== 2 && e.code !== 'ENOENT' ? reject(e) : resolve()));
  }
}

module.exports = { verifiedOffset, verifiedRemoteOffset, remoteStat, uploadPart, commitUpload, commitIfMissing, remoteExists, assertActive };
