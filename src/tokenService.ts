import jwt from 'jsonwebtoken';

export interface Env {
	JWT_ACCESS_SECRET: string;
}

interface TokenPayload {
	userId: string;
	type: 'access' | 'refresh' | 'reset';
}

export const verifyAccessToken = (token: string, env: Env): { userId: string } => {
	try {
		const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET) as TokenPayload;
		if (decoded.type !== 'access') {
			throw new Error('Invalid token type');
		}
		return { userId: decoded.userId };
	} catch (error) {
		throw error;
	}
};
