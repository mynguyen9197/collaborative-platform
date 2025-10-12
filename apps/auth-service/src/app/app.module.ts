import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthModule } from './auth/auth.module';
import databaseConfig from './config/database.config';

@Module({
  imports: [ // loads environment variables
    ConfigModule.forRoot({
      isGlobal: true, // makes ConfigModule available globally
      envFilePath: process.cwd() + '/.env', // Use process.cwd() to get the root directory
      load: [databaseConfig],
    }),
    TypeOrmModule.forRootAsync({ // sets up database connection using config
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        ...configService.get('database'),
      }),
      inject: [ConfigService],
    }),
    AuthModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
