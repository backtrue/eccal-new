/**
 * Google Analytics Connection Management
 * Allows users to link a separate Google account for GA4 access
 */
import type { Express } from "express";
import { storage } from "./storage";
import { google } from "googleapis";
import jwt from "jsonwebtoken";
import { randomUUID } from "node:crypto";
import { db } from "./db";
import { googleAnalyticsConnections } from "@shared/schema";
import { eq } from "drizzle-orm";
import { secureTokenService } from "./secureTokenService";
import { validateGa4ConnectionTicket } from "./ga4ConnectionTicket";

const JWT_SECRET = process.env.JWT_SECRET || 'your-super-secret-jwt-key-change-this-in-production';
const GA_OAUTH_STATE_PURPOSE = 'ga4-account-linking';
const GA_OAUTH_STATE_TTL = '10m';

function createGAOAuthState(userId: string): string {
  return jwt.sign(
    {
      sub: userId,
      purpose: GA_OAUTH_STATE_PURPOSE,
      jti: randomUUID(),
    },
    JWT_SECRET,
    { expiresIn: GA_OAUTH_STATE_TTL },
  );
}

function getUserIdFromGAOAuthState(state: unknown): string | null {
  if (typeof state !== 'string' || state.length === 0) {
    return null;
  }

  try {
    const payload = jwt.verify(state, JWT_SECRET, { algorithms: ['HS256'] });
    if (
      typeof payload === 'string' ||
      payload.purpose !== GA_OAUTH_STATE_PURPOSE ||
      typeof payload.sub !== 'string' ||
      payload.sub.length === 0
    ) {
      return null;
    }

    return payload.sub;
  } catch {
    return null;
  }
}

export function setupGAConnection(app: Express) {
  const getBaseUrl = () => {
    if (process.env.NODE_ENV === 'production') {
      return 'https://eccal.thinkwithblack.com';
    }
    return 'http://localhost:5000';
  };

  // Initialize OAuth2 client
  const createOAuth2Client = () => {
    return new google.auth.OAuth2(
      process.env.GOOGLE_CLIENT_ID,
      process.env.GOOGLE_CLIENT_SECRET,
      `${getBaseUrl()}/api/auth/google-analytics/callback`
    );
  };

  /**
   * Start GA4 account linking process
   * Requires user to be logged in
   */
  app.get('/api/auth/google-analytics', (req: any, res) => {
    if (!req.user) {
      return res.status(401).json({ 
        error: 'Not authenticated',
        message: '請先登入再連結 GA4 帳號' 
      });
    }

    try {
      if (req.query.ga4_ticket !== undefined &&
          !validateGa4ConnectionTicket(req.query.ga4_ticket, req.user.id, process.env.TOKEN_ENCRYPTION_KEY)) {
        return res.status(403).json({error:"GA4_CONNECTION_REJECTED"});
      }
      const oauth2Client = createOAuth2Client();
      const state = createGAOAuthState(req.user.id);
      const authUrl = oauth2Client.generateAuthUrl({
        access_type: 'offline',
        prompt: 'consent', // Force consent to get refresh token
        state,
        scope: [
          'profile',
          'email',
          'https://www.googleapis.com/auth/analytics.readonly'
        ],
      });

      console.log(`🔗 User ${req.user.email} starting GA4 account linking`);
      return res.redirect(authUrl);
    } catch (error) {
      console.error('GA4 OAuth start error:', error);
      return res.status(503).json({
        error: 'GA OAuth unavailable',
        message: '目前無法啟動 GA4 連結，請稍後再試',
      });
    }
  });

  /**
   * Handle OAuth callback for GA4 linking
   */
  app.get('/api/auth/google-analytics/callback', async (req: any, res) => {
    try {
      const code = typeof req.query.code === 'string' ? req.query.code : '';
      const userId = getUserIdFromGAOAuthState(req.query.state);

      if (!userId) {
        return res.status(401).send('OAuth state expired or invalid. Please try again.');
      }

      if (!req.user || req.user.id !== userId) {
        return res.status(401).send('Authentication expired. Please log in and try again.');
      }

      if (!code) {
        return res.status(400).send('Missing OAuth authorization code.');
      }

      const oauth2Client = createOAuth2Client();
      
      // Exchange code for tokens
      const { tokens } = await oauth2Client.getToken(code);
      oauth2Client.setCredentials(tokens);

      // Get user info from Google
      const oauth2 = google.oauth2({ version: 'v2', auth: oauth2Client });
      const { data } = await oauth2.userinfo.get();

      console.log(`✅ GA4 OAuth successful for user ${userId}, linking to ${data.email}`);

      // Get existing connection to preserve refresh token if needed
      const existingConnection = await db
        .select()
        .from(googleAnalyticsConnections)
        .where(eq(googleAnalyticsConnections.userId, userId))
        .limit(1);

      // Determine refresh token to store
      // CRITICAL: Preserve old refresh token if Google doesn't provide a new one
      let refreshTokenToStore = tokens.refresh_token;
      if (!refreshTokenToStore && existingConnection.length > 0) {
        // Fetch old token from secure storage
        const oldToken = await secureTokenService.getToken(userId, 'google_analytics');
        if (oldToken?.refreshToken) {
          refreshTokenToStore = oldToken.refreshToken;
          console.log(`⚠️ Preserving existing refresh token for user ${userId}`);
        }
      }

      // Store tokens securely in secureTokenService
      const { invalidateGa4Source } = await import("./ga4Runtime");
      await invalidateGa4Source(userId);
      await secureTokenService.storeToken(userId, 'google_analytics', {
        accessToken: tokens.access_token || '',
        refreshToken: refreshTokenToStore || undefined,
        // Google's expiry_date is already in milliseconds, use it directly
        expiresAt: tokens.expiry_date ? new Date(tokens.expiry_date) : new Date(Date.now() + 3600000),
      });

      // Store only non-sensitive metadata in database
      const connectionData = {
        userId,
        googleEmail: data.email || '',
        googleId: data.id || '',
        updatedAt: new Date(),
      };

      if (existingConnection.length > 0) {
        // Update existing connection
        await db
          .update(googleAnalyticsConnections)
          .set({
            ...connectionData,
            // Repair legacy rows that were created without a timestamp.
            createdAt: existingConnection[0].createdAt ?? new Date(),
          })
          .where(eq(googleAnalyticsConnections.userId, userId));
        
        console.log(`🔄 Updated GA4 connection metadata for user ${userId}`);
      } else {
        // Create new connection
        await db.insert(googleAnalyticsConnections).values(connectionData);
        console.log(`➕ Created new GA4 connection for user ${userId}`);
      }

      // Redirect to settings page with success message
      await invalidateGa4Source(userId, undefined, "after", true);
      res.redirect('/settings?ga_linked=success');
    } catch (error) {
      console.error('GA4 OAuth callback failed');
      res.redirect('/settings?ga_linked=error');
    }
  });

  /**
   * Get current GA4 connection status
   */
  app.get('/api/analytics/ga-connection', async (req: any, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: 'Not authenticated' });
      }

      const connection = await db
        .select({
          googleEmail: googleAnalyticsConnections.googleEmail,
          createdAt: googleAnalyticsConnections.createdAt,
          updatedAt: googleAnalyticsConnections.updatedAt,
        })
        .from(googleAnalyticsConnections)
        .where(eq(googleAnalyticsConnections.userId, req.user.id))
        .limit(1);

      if (connection.length === 0) {
        return res.json({ 
          connected: false,
          message: '尚未連結 GA4 帳號' 
        });
      }

      // Check if token exists in secure storage
      const tokenValid = await secureTokenService.hasValidToken(req.user.id, 'google_analytics');

      res.json({
        connected: tokenValid,
        googleEmail: connection[0].googleEmail || null,
        // Legacy records may have a missing created_at value. The last
        // metadata update is still a real connection timestamp; if neither
        // exists, keep it null so the client can omit the field safely.
        connectedAt: connection[0].createdAt ?? connection[0].updatedAt ?? null,
        tokenValid,
      });
    } catch (error) {
      console.error('Error fetching GA connection:', error);
      res.status(500).json({ error: 'Failed to fetch GA connection status' });
    }
  });

  /**
   * Disconnect GA4 account
   */
  app.post('/api/analytics/disconnect-ga', async (req: any, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: 'Not authenticated' });
      }

      // Delete tokens from secure storage
      const { invalidateGa4Source } = await import("./ga4Runtime");
      await invalidateGa4Source(req.user.id);
      await secureTokenService.deleteToken(req.user.id, 'google_analytics');

      // Delete metadata from database
      await db
        .delete(googleAnalyticsConnections)
        .where(eq(googleAnalyticsConnections.userId, req.user.id));

      await invalidateGa4Source(req.user.id, undefined, "after");
      console.log(`🗑️ Disconnected GA4 account for user ${req.user.id}`);

      res.json({ 
        success: true,
        message: 'GA4 帳號已斷開連結' 
      });
    } catch (error) {
      console.error('Error disconnecting GA:', error);
      res.status(500).json({ error: 'Failed to disconnect GA account' });
    }
  });
}

/**
 * Helper function to get OAuth client for GA4 operations
 * Checks for dedicated GA4 connection first, falls back to main account
 * Automatically refreshes when only refresh token is available
 */
export async function getGAOAuthClient(userId: string): Promise<any> {
  const { buildOAuthClientFromToken } = require('./googleOAuthHelper');
  
  // Try to get dedicated GA4 connection token first
  const gaToken = await secureTokenService.getToken(userId, 'google_analytics');
  
  if (gaToken) {
    // Check if we need to refresh (no access token or expired)
    const needsRefresh = !gaToken.accessToken || 
      (gaToken.expiresAt && gaToken.expiresAt < new Date());
    
    if (needsRefresh && gaToken.refreshToken) {
      console.log(`🔄 GA4 token needs refresh for user ${userId}, refreshing now...`);
      const oauth2Client = buildOAuthClientFromToken(gaToken);
      
      try {
        const { credentials } = await oauth2Client.refreshAccessToken();
        
        // Store refreshed tokens
        await secureTokenService.storeToken(userId, 'google_analytics', {
          accessToken: credentials.access_token!,
          refreshToken: credentials.refresh_token || gaToken.refreshToken,
          expiresAt: credentials.expiry_date ? 
            new Date(credentials.expiry_date) :
            new Date(Date.now() + 3600000),
        });
        
        console.log(`✅ GA4 token refreshed for user ${userId}`);
        // Return client with fresh credentials
        return oauth2Client;
      } catch (error) {
        console.error(`Failed to refresh GA4 token for user ${userId}:`, error);
        console.log(`⚠️ GA4 token refresh failed, falling back to main account for user ${userId}`);
        // Don't throw - fall through to try main account token
      }
    } else if (!needsRefresh) {
      // Token is valid, use it directly
      const oauth2Client = buildOAuthClientFromToken(gaToken);
      const gaConnection = await db
        .select()
        .from(googleAnalyticsConnections)
        .where(eq(googleAnalyticsConnections.userId, userId))
        .limit(1);
      
      const email = gaConnection.length > 0 ? gaConnection[0].googleEmail : 'unknown';
      console.log(`✅ Using dedicated GA4 connection for user ${userId} (${email})`);
      return oauth2Client;
    }
  }

  // Fall back to main account token
  const mainToken = await secureTokenService.getToken(userId, 'google');
  if (mainToken) {
    // Check if we need to refresh main account token
    const needsRefresh = !mainToken.accessToken || 
      (mainToken.expiresAt && mainToken.expiresAt < new Date());
    
    if (needsRefresh && mainToken.refreshToken) {
      console.log(`🔄 Main account token needs refresh for user ${userId}, refreshing now...`);
      const oauth2Client = buildOAuthClientFromToken(mainToken);
      
      try {
        const { credentials } = await oauth2Client.refreshAccessToken();
        
        // Store refreshed tokens
        await secureTokenService.storeToken(userId, 'google', {
          accessToken: credentials.access_token!,
          refreshToken: credentials.refresh_token || mainToken.refreshToken,
          expiresAt: credentials.expiry_date ? 
            new Date(credentials.expiry_date) :
            new Date(Date.now() + 3600000),
        });
        
        console.log(`✅ Main account token refreshed for user ${userId}`);
        // Return client with fresh credentials
        return oauth2Client;
      } catch (error) {
        console.error(`Failed to refresh main account token for user ${userId}:`, error);
        throw error;
      }
    }
    
    const oauth2Client = buildOAuthClientFromToken(mainToken);
    console.log(`⚠️ Using main account for user ${userId}`);
    return oauth2Client;
  }

  // No tokens available
  throw new Error(`No Google OAuth tokens found for user ${userId}`);
}
