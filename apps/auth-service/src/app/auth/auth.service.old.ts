import {
  Injectable,
  ConflictException,
  UnauthorizedException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { User, AuthProvider } from '../entities/user.entity';
import { RegisterDto, LoginDto, AuthResponseDto } from '../dto/auth.dto';
import { RefreshTokenService } from '../services/refresh-token.service';

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(User)
    private userRepository: Repository<User>,
    private jwtService: JwtService,
    private refreshTokenService: RefreshTokenService,
  ) {}

  async register(
    registerDto: RegisterDto,
    sessionInfo?: { deviceInfo?: string; ipAddress?: string },
  ): Promise<AuthResponseDto> {
    const { email, password, firstName, lastName, avatar } = registerDto;

    // Check if user already exists
    const existingUser = await this.userRepository.findOne({
      where: { email },
    });

    if (existingUser) {
      throw new ConflictException('User with this email already exists');
    }

    // Hash password
    const saltRounds = 12;
    const hashedPassword = await bcrypt.hash(password, saltRounds);

    // Create new user
    const user = this.userRepository.create({
      email,
      password: hashedPassword,
      firstName,
      lastName,
      avatar,
      provider: AuthProvider.LOCAL,
    });

    const savedUser = await this.userRepository.save(user);

    // Generate access token
    const accessToken = await this.generateAccessToken(savedUser);

    // Create refresh token
    const refreshTokenResult = await this.refreshTokenService.createRefreshToken({
      userId: savedUser.id,
      deviceInfo: sessionInfo?.deviceInfo,
      ipAddress: sessionInfo?.ipAddress,
    });

    return {
      access_token: accessToken,
      refresh_token: refreshTokenResult.token,
      user: savedUser.toSafeObject(),
    };
  }

  async login(
    loginDto: LoginDto,
    sessionInfo?: { deviceInfo?: string; ipAddress?: string },
  ): Promise<AuthResponseDto> {
    const { email, password } = loginDto;

    // Find user with password (normally hidden)
    const user = await this.userRepository.findOne({
      where: { email, provider: AuthProvider.LOCAL },
      select: ['id', 'email', 'password', 'firstName', 'lastName', 'avatar', 'isActive'],
    });

    if (!user || !user.isActive) {
      throw new UnauthorizedException('Invalid email or password');
    }

    // Verify password
    const isPasswordValid = await bcrypt.compare(password, user.password);
    if (!isPasswordValid) {
      throw new UnauthorizedException('Invalid email or password');
    }

    // Generate access token
    const accessToken = await this.generateAccessToken(user);

    // Create refresh token
    const refreshTokenResult = await this.refreshTokenService.createRefreshToken({
      userId: user.id,
      deviceInfo: sessionInfo?.deviceInfo,
      ipAddress: sessionInfo?.ipAddress,
    });

    return {
      access_token: accessToken,
      refresh_token: refreshTokenResult.token,
      user: user.toSafeObject(),
    };
  }

  async refreshTokens(
    userId: string,
    refreshToken: string,
    sessionInfo?: { deviceInfo?: string; ipAddress?: string },
  ): Promise<AuthResponseDto> {
    // Validate refresh token
    const validation = await this.refreshTokenService.validateRefreshToken(
      refreshToken,
      userId,
    );

    if (!validation.isValid || !validation.token) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    // Get user
    const user = await this.userRepository.findOne({
      where: { id: userId, isActive: true },
    });

    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    // Rotate refresh token for enhanced security
    const newRefreshTokenResult = await this.refreshTokenService.rotateRefreshToken(
      refreshToken,
      userId,
      sessionInfo?.deviceInfo,
      sessionInfo?.ipAddress,
    );

    if (!newRefreshTokenResult) {
      throw new UnauthorizedException('Token rotation failed');
    }

    // Generate new access token
    const accessToken = await this.generateAccessToken(user);

    return {
      access_token: accessToken,
      refresh_token: newRefreshTokenResult.token,
      user: user.toSafeObject(),
    };
  }

  async logout(userId: string, refreshToken?: string): Promise<void> {
    if (refreshToken) {
      // Logout from specific session
      const validation = await this.refreshTokenService.validateRefreshToken(
        refreshToken,
        userId,
      );
      
      if (validation.isValid && validation.token) {
        await this.refreshTokenService.revokeToken(validation.token.id, userId);
      }
    } else {
      // Logout from all sessions
      await this.refreshTokenService.revokeAllUserTokens(userId);
    }
  }

  async validateUser(userId: string): Promise<User> {
    const user = await this.userRepository.findOne({
      where: { id: userId, isActive: true },
    });

    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    return user;
  }

  async validateOAuthUser(
    oauthData: {
      providerId: string;
      email: string;
      firstName: string;
      lastName: string;
      avatar?: string;
    },
    provider: 'google' | 'github',
    sessionInfo?: { deviceInfo?: string; ipAddress?: string },
  ): Promise<AuthResponseDto> {
    // Check if user exists by email or provider ID
    let user = await this.userRepository.findOne({
      where: [
        { email: oauthData.email },
        { providerId: oauthData.providerId, provider: provider as AuthProvider },
      ],
    });

    if (user) {
      // Update user info if needed
      user.firstName = oauthData.firstName;
      user.lastName = oauthData.lastName;
      user.avatar = oauthData.avatar || user.avatar;
      user.provider = provider as AuthProvider;
      user.providerId = oauthData.providerId;
    } else {
      // Create new user
      user = this.userRepository.create({
        email: oauthData.email,
        firstName: oauthData.firstName,
        lastName: oauthData.lastName,
        avatar: oauthData.avatar,
        provider: provider as AuthProvider,
        providerId: oauthData.providerId,
        emailVerified: true, // OAuth emails are pre-verified
      });
    }

    const savedUser = await this.userRepository.save(user);

    // Generate access token
    const accessToken = await this.generateAccessToken(savedUser);

    // Create refresh token
    const refreshTokenResult = await this.refreshTokenService.createRefreshToken({
      userId: savedUser.id,
      deviceInfo: sessionInfo?.deviceInfo,
      ipAddress: sessionInfo?.ipAddress,
    });

    return {
      access_token: accessToken,
      refresh_token: refreshTokenResult.token,
      user: savedUser.toSafeObject(),
    };
  }

  // Get user's active sessions
  async getUserSessions(userId: string) {
    const sessions = await this.refreshTokenService.getUserActiveSessions(userId);
    return sessions.map(session => session.toSafeObject());
  }

  // Revoke specific session
  async revokeSession(userId: string, sessionId: string): Promise<boolean> {
    return this.refreshTokenService.revokeToken(sessionId, userId);
  }

  private async generateAccessToken(user: User): Promise<string> {
    const payload = {
      sub: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
    };

    return this.jwtService.signAsync(payload, { expiresIn: '15m' });
  }
}
