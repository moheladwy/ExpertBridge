import test from 'node:test';
import assert from 'node:assert/strict';
import { presignedPutHeaders } from '../src/features/media/uploadHeaders.ts';

const metadata = { name: 'photo.png', size: 2048, type: 'image', extension: '.png' };

test('the signed header values the API returns are sent verbatim (#477)', () => {
	const headers = presignedPutHeaders(
		{
			url: 'https://bucket.example/key',
			key: 'key',
			type: 'image/png',
			headers: {
				'Cache-Control': 'public,max-age=600',
				'x-amz-meta-cache-control': 'public,max-age=600',
				'x-amz-meta-max-size': '209715200',
				'x-amz-meta-file-key': 'key',
			},
		},
		metadata
	);

	assert.deepEqual(headers, {
		'Cache-Control': 'public,max-age=600',
		'x-amz-meta-cache-control': 'public,max-age=600',
		'x-amz-meta-max-size': '209715200',
		'x-amz-meta-file-key': 'key',
	});
});

test('an API without returned headers gets the previously deployed values', () => {
	const headers = presignedPutHeaders({ url: 'https://bucket.example/key', key: 'key', type: 'image/png' }, metadata);

	assert.deepEqual(headers, {
		'x-amz-meta-file-name': 'photo.png',
		'x-amz-meta-file-size': '2048',
		'x-amz-meta-file-type': 'image',
		'x-amz-meta-file-extension': '.png',
		'x-amz-meta-file-key': 'key',
		'x-amz-meta-cache-control': 'public,max-age=31536000',
		'x-amz-meta-max-size': '157286400',
		'Cache-Control': 'public,max-age=31536000',
	});
});

test('the picker offers only types the API can attach', async () => {
	const { readFile } = await import('node:fs/promises');
	const source = await readFile(new URL('../src/views/components/custom/FileUpload.tsx', import.meta.url), 'utf8');
	const accept = source.match(/accept="([^"]*)"/)?.[1] ?? '';

	assert.ok(accept.length > 0);
	assert.ok(!accept.includes('video/ogg'), accept);
});
