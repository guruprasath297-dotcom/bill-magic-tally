const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

async function atomicWrite(file, value) {
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(temporary, value, { encoding: 'utf8', mode: 0o600 });
  await fs.rename(temporary, file);
}

async function writeMasterExportDiagnostic(directory, diagnostic) {
  const requestFile = 'latest-stock-item-export-request.xml';
  const responseFile = 'latest-stock-item-export-response.xml';
  const summaryFile = 'latest-stock-item-export-summary.json';
  const { body: requestBody, ...requestMetadata } = diagnostic.request;
  const { body: responseBody, ...responseMetadata } = diagnostic.response;
  const summary = {
    ...diagnostic,
    request: { ...requestMetadata, body_file: requestFile },
    response: { ...responseMetadata, body_file: responseFile, body_characters: responseBody.length },
  };

  await atomicWrite(path.join(directory, requestFile), requestBody);
  await atomicWrite(path.join(directory, responseFile), responseBody);
  await atomicWrite(path.join(directory, summaryFile), JSON.stringify(summary, null, 2));
}

module.exports = { writeMasterExportDiagnostic };