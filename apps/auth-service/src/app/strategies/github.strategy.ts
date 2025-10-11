import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy } from 'passport-github2';
import { AuthService } from '../auth/auth.service';

@Injectable()
export class GitHubStrategy extends PassportStrategy(Strategy, 'github') {
  constructor(
    private configService: ConfigService,
    private authService: AuthService,
  ) {
    super({
      clientID: configService.get('GITHUB_CLIENT_ID'),
      clientSecret: configService.get('GITHUB_CLIENT_SECRET'),
      callbackURL: configService.get('GITHUB_CALLBACK_URL') || 'http://localhost:3001/api/auth/github/callback',
      scope: ['user:email'],
    });
  }

  async validate(
    accessToken: string,
    refreshToken: string,
    profile: any,
  ): Promise<any> {
    try {
      const { id, username, displayName, emails, photos } = profile;
      
      // GitHub might not always return name parts, so we parse displayName
      const fullName = displayName || username || '';
      const nameParts = fullName.split(' ');
      const firstName = nameParts[0] || username;
      const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : '';

      const userPayload = {
        providerId: id.toString(),
        email: emails?.[0]?.value || `${username}@github.local`, // Fallback email
        firstName,
        lastName,
        avatar: photos?.[0]?.value,
        accessToken,
      };

      const user = await this.authService.validateOAuthUser(userPayload, 'github');
      return user;
    } catch (error) {
      throw error;
    }
  }
}
