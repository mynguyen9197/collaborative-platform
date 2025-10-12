import {
  Injectable,
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { UsersService } from '../users/users.service';
import { User } from '../entities/user.entity';
import { RefreshToken } from '../entities/refresh-token.entity';
import { RegisterDto, AuthResponseDto } from '../dto/auth.dto';

@Injectable()
export class AuthService {
  constructor(
    private usersService: UsersService,
    private jwtService: JwtService,
    private configService: ConfigService,
    @InjectRepository(RefreshToken)
    private refreshTokenRepository: Repository<RefreshToken>,
  ) {}

  // Register new user
  async register(registerDto: RegisterDto): Promise<AuthResponseDto> {
    const { email, password, fullName } = registerDto;

    // Check if user exists
    const existingUser = await this.usersService.findByEmail(email);
    if (existingUser) {
      throw new ConflictException('Email already registered');
    }

    // Hash password
    const passwordHash = await bcrypt.hash(password, 10);

    // Create user
    const user = await this.usersService.create({
      email,
      passwordHash,
      fullName,
      emailVerified: false,
    });

    // Generate tokens
    return this.generateAuthResponse(user);
  }

  // Login with email/password
  async login(user: User): Promise<AuthResponseDto> {
    return this.generateAuthResponse(user);
  }

  // Validate user credentials
  async validateUser(email: string, password: string): Promise<User | null> {
    const user = await this.usersService.findByEmail(email);

    if (!user || !user.passwordHash) {
      return null;
    }

    const isPasswordValid = await bcrypt.compare(password, user.passwordHash);

    if (!isPasswordValid) {
      return null;
    }

    if (!user.isActive) {
      throw new UnauthorizedException('Account is disabled');
    }

    return user;
  }

  // OAuth validation
  async validateOAuthUser(profile: {
    oauthId: string;
    email: string;
    fullName: string;
    avatarUrl?: string;
    provider: string;
  }): Promise<User> {
    // Check if user exists with OAuth
    let user = await this.usersService.findByOAuth(
      profile.provider,
      profile.oauthId,
    );

    if (user) {
      return user;
    }

    // Check if user exists with email
    user = await this.usersService.findByEmail(profile.email);

    if (user) {
      // Link OAuth to existing account
      return this.usersService.update(user.id, {
        oauthProvider: profile.provider,
        oauthId: profile.oauthId,
        avatarUrl: profile.avatarUrl || user.avatarUrl,
        emailVerified: true,
      });
    }

    // Create new user
    return this.usersService.create({
      email: profile.email,
      fullName: profile.fullName,
      avatarUrl: profile.avatarUrl,
      oauthProvider: profile.provider,
      oauthId: profile.oauthId,
      emailVerified: true,
    });
  }

  // Refresh access token
  async refreshToken(oldRefreshToken: string): Promise<AuthResponseDto> {
    // Find refresh token
    const tokenRecord = await this.refreshTokenRepository.findOne({
      where: { token: oldRefreshToken },
      relations: ['user'],
    });

    if (!tokenRecord) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    if (tokenRecord.isRevoked) {
      throw new UnauthorizedException('Refresh token has been revoked');
    }

    if (new Date() > tokenRecord.expiresAt) {
      throw new UnauthorizedException('Refresh token expired');
    }

    // Revoke old token
    tokenRecord.isRevoked = true;
    await this.refreshTokenRepository.save(tokenRecord);

    // Generate new tokens
    return this.generateAuthResponse(tokenRecord.user);
  }

  // Logout (revoke refresh token)
  async logout(refreshToken: string): Promise<void> {
    const tokenRecord = await this.refreshTokenRepository.findOne({
      where: { token: refreshToken },
    });

    if (tokenRecord) {
      tokenRecord.isRevoked = true;
      await this.refreshTokenRepository.save(tokenRecord);
    }
  }

  // Helper function to parse time string to milliseconds
  private parseExpiration(expiresIn: string): number {
    const time = parseInt(expiresIn.slice(0, -1)); // Get number part
    const unit = expiresIn.slice(-1); // Get unit (d, h, m, s)

    switch (unit) {
      case 'd':
        return time * 24 * 60 * 60 * 1000; // days to ms
      case 'h':
        return time * 60 * 60 * 1000; // hours to ms
      case 'm':
        return time * 60 * 1000; // minutes to ms
      case 's':
        return time * 1000; // seconds to ms
      default:
        return 7 * 24 * 60 * 60 * 1000; // default 7 days
    }
  }

  // Updated generateAuthResponse method
  private async generateAuthResponse(user: User): Promise<AuthResponseDto> {
    const payload = { sub: user.id, email: user.email };

    // Generate access token
    const accessToken = this.jwtService.sign(payload, {
      secret: this.configService.get<string>('JWT_SECRET'),
      expiresIn: this.configService.get<string>('JWT_EXPIRES_IN') || '15m',
    });

    // Generate refresh token
    const refreshTokenExpiry = this.configService.get<string>('JWT_REFRESH_EXPIRES_IN') || '7d';
    const refreshToken = this.jwtService.sign(payload, {
      secret: this.configService.get<string>('JWT_REFRESH_SECRET'),
      expiresIn: refreshTokenExpiry,
    });

    const expiresInMs = this.parseExpiration(refreshTokenExpiry);
    const expiresAt = new Date(Date.now() + expiresInMs);

    // Save refresh token to database
    await this.refreshTokenRepository.save({
      userId: user.id,
      token: refreshToken,
      expiresAt,
    });

    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        avatarUrl: user.avatarUrl,
      },
    };
  }

  // Get current user
  async getCurrentUser(userId: string): Promise<User> {
    const user = await this.usersService.findById(userId);
    
    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    return user;
  }
}
