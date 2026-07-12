// src/index.ts

import { S3Client, PutObjectCommand, HeadObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { verifyAccessToken } from './tokenService';

export interface Env {
	CLOUDFLARE_ACCOUNT_ID: string;
	R2_ACCESS_KEY_ID: string;
	R2_SECRET_ACCESS_KEY: string;
	R2_BUCKET_NAME: string;
	FRONTEND_URL?: string;
	JWT_ACCESS_SECRET: string;
}

interface PresignBody {
	filename: string;
	fileType: string;
	fileSize: number;
}

interface ConfirmBody {
	key: string;
}

const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

const MAX_FILE_SIZE = 10 * 1024 * 1024; //10MB
const PRESIGNED_URL_EXPIRY = 60 * 60; //1 hour

function createS3Client(env: Env): S3Client {
	return new S3Client({
		region: 'auto',
		endpoint: `https://${env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`,
		credentials: {
			accessKeyId: env.R2_ACCESS_KEY_ID,
			secretAccessKey: env.R2_SECRET_ACCESS_KEY,
		},
	});
}

export default {
	async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);
		const path = url.pathname;
		const method = request.method;

		const corsHeaders: HeadersInit = {
			'Access-Control-Allow-Origin': env.FRONTEND_URL ?? '*',
			'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
			'Access-Control-Allow-Headers': 'Content-Type, Authorization',
		};

		if (method === 'OPTIONS') {
			return new Response(null, {
				headers: corsHeaders,
			});
		}

		try {
			const userId = await authenticateUser(request, env);

			console.log('userId', userId);

			if (!userId) {
				return json(
					{
						error: 'Unauthorized',
					},
					401,
					corsHeaders,
				);
			}

			if (path === '/api/uploads/presign' && method === 'POST') {
				return handlePresign(request, userId, env, corsHeaders);
			}

			if (path === '/api/uploads/confirm' && method === 'POST') {
				return handleConfirm(request, userId, env, corsHeaders);
			}

			if (path === '/api/uploads/delete' && method === 'POST') {
				return handleDelete(request, userId, env, corsHeaders);
			}

			return json(
				{
					error: 'Not Found',
				},
				404,
				corsHeaders,
			);
		} catch (error) {
			console.error(error);

			return json(
				{
					error: error instanceof Error ? error.message : 'Internal server error',
				},
				500,
				corsHeaders,
			);
		}
	},
};

async function handlePresign(request: Request, userId: string, env: Env, corsHeaders: HeadersInit): Promise<Response> {
	console.log(request);
	try {
		const body = (await request.json()) as PresignBody;

		console.log(body);

		const { filename, fileType, fileSize } = body;

		if (!ALLOWED_MIME_TYPES.includes(fileType)) {
			return json(
				{
					error: 'File type not allowed',
				},
				400,
				corsHeaders,
			);
		}

		if (fileSize > MAX_FILE_SIZE) {
			return json(
				{
					error: 'File too large',
				},
				400,
				corsHeaders,
			);
		}

		const timestamp = Date.now();

		const safeFilename = filename.replace(/[^a-zA-Z0-9.-]/g, '_');

		const key = `products/${userId}/${timestamp}-${safeFilename}`;

		const s3 = createS3Client(env);

		const command = new PutObjectCommand({
			Bucket: env.R2_BUCKET_NAME,
			Key: key,
			ContentType: fileType,
		});

		const uploadUrl = await getSignedUrl(s3, command, {
			expiresIn: PRESIGNED_URL_EXPIRY,
		});

		return json(
			{
				uploadUrl,
				key,
				expiresIn: PRESIGNED_URL_EXPIRY,
			},
			200,
			corsHeaders,
		);
	} catch (error) {
		console.error(error);

		return json(
			{
				error: error instanceof Error ? error.message : 'Failed generating upload URL',
			},
			500,
			corsHeaders,
		);
	}
}

async function handleConfirm(request: Request, _userId: string, env: Env, corsHeaders: HeadersInit): Promise<Response> {
	try {
		const body = (await request.json()) as ConfirmBody;

		const s3 = createS3Client(env);

		const command = new HeadObjectCommand({
			Bucket: env.R2_BUCKET_NAME,
			Key: body.key,
		});

		await s3.send(command);

		return json(
			{
				success: true,
				key: body.key,
				message: 'Upload confirmed successfully',
			},
			200,
			corsHeaders,
		);
	} catch (error) {
		console.error(error);

		return json(
			{
				error: error instanceof Error ? error.message : 'Failed confirming upload',
			},
			500,
			corsHeaders,
		);
	}
}

async function handleDelete(request: Request, userId: string, env: Env, corsHeaders: HeadersInit): Promise<Response> {
	const { key } = (await request.json()) as {
		key: string;
	};

	if (!key.startsWith(`products/${userId}/`)) {
		return new Response(
			JSON.stringify({
				error: 'Forbidden',
			}),
			{
				status: 403,
				headers: {
					'Content-Type': 'application/json',
					...corsHeaders,
				},
			},
		);
	}
	const s3 = createS3Client(env);

	const headCommand = new HeadObjectCommand({
		Bucket: env.R2_BUCKET_NAME,
		Key: key,
	});

	try {
		await s3.send(headCommand);
	} catch {
		return json(
			{
				error: 'File not found',
			},
			404,
			corsHeaders,
		);
	}

	const command = new DeleteObjectCommand({
		Bucket: env.R2_BUCKET_NAME,
		Key: key,
	});

	await s3.send(command);

	return json(
		{
			success: true,
			key,
			message: 'File Deleted Successfully',
		},
		200,
		corsHeaders,
	);
}

async function authenticateUser(request: Request, env: Env): Promise<string | null> {
	const authHeader = request.headers.get('Authorization');

	if (!authHeader?.startsWith('Bearer ')) {
		return null;
	}

	const token = authHeader.substring(7);
	console.log('token', token);
	const decoded = verifyAccessToken(token, env);

	if (decoded.userId) {
		return decoded.userId;
	}

	return null;
}

function json(data: unknown, status: number, corsHeaders: HeadersInit): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: {
			'Content-Type': 'application/json',
			...corsHeaders,
		},
	});
}
