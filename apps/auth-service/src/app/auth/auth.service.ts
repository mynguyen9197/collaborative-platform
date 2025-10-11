import {
  Injectable,
  ConflictException,
  UnauthorizedException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { v4 as uuidv4 } from 'uuid';
import { User, AuthProvider } from '../entities/user.entity';
import { RefreshToken } from '../entities/refresh-token.entity';
import {
  RegisterDto,
  LoginDto,
  AuthResponseDto,
  RefreshTokenDto,
  ChangePasswordDto,
  ForgotPasswordDto,
  ResetPasswordDto,
} from '../dto/auth.dto';

@Injectable()
export class AuthService {
  private readonly REFRESH_TOKEN_EXPIRY_DAYS = 7;

  constructor(
    @InjectRepository(User)
    private userRepository: Repository<User>,
    @InjectRepository(RefreshToken)
    private refreshTokenRepository: Repository<RefreshToken>,
    private jwtService: JwtService,
    private configService: ConfigService,
  ) {}

  async register(registerDto: RegisterDto): Promise<AuthResponseDto> {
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

    // Generate tokens
    const tokens = await this.generateTokens(savedUser);

    // Save refresh token
    savedUser.refreshToken = await bcrypt.hash(tokens.refresh_token, 10);
    await this.userRepository.save(savedUser);

    return {
      ...tokens,
      user: savedUser.toSafeObject(),
    };
  }

  async login(loginDto: LoginDto): Promise<AuthResponseDto> {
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

    // Generate tokens
    const tokens = await this.generateTokens(user);

    // Save refresh token
    user.refreshToken = await bcrypt.hash(tokens.refresh_token, 10);
    await this.userRepository.save(user);

    return {
      ...tokens,
      user: user.toSafeObject(),
    };
  }

  async refreshTokens(userId: string, refreshToken: string): Promise<AuthResponseDto> {
    const user = await this.userRepository.findOne({
      where: { id: userId },
      select: ['id', 'email', 'firstName', 'lastName', 'avatar', 'refreshToken', 'isActive'],
    });

    if (!user || !user.isActive || !user.refreshToken) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    // Verify refresh token
    const isRefreshTokenValid = await bcrypt.compare(refreshToken, user.refreshToken);
    if (!isRefreshTokenValid) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    // Generate new tokens
    const tokens = await this.generateTokens(user);

    // Save new refresh token
    user.refreshToken = await bcrypt.hash(tokens.refresh_token, 10);
    await this.userRepository.save(user);

    return {
      ...tokens,
      user: user.toSafeObject(),
    };
  }

  async logout(userId: string): Promise<void> {
    await this.userRepository.update(userId, { refreshToken: null });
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

    // Generate tokens
    const tokens = await this.generateTokens(savedUser);

    // Save refresh token
    savedUser.refreshToken = await bcrypt.hash(tokens.refresh_token, 10);
    await this.userRepository.save(savedUser);

    return {
      ...tokens,
      user: savedUser.toSafeObject(),
    };
  }

  private async generateTokens(user: User): Promise<{ access_token: string; refresh_token: string }> {
    const payload = {
      sub: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
    };

    // Generate access token (JWT)
    const access_token = this.jwtService.sign(payload);

    // Generate refresh token (UUID)
    const refresh_token = uuidv4();
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + this.REFRESH_TOKEN_EXPIRY_DAYS);

    // Save refresh token to database
    const refreshTokenEntity = this.refreshTokenRepository.create({
      token: refresh_token,
      user,
      userId: user.id,
      expiresAt,
    });

    await this.refreshTokenRepository.save(refreshTokenEntity);

    return { access_token, refresh_token };
  }
}
