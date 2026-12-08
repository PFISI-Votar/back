import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AdminAuth } from '@/auth/decorators/admin-auth.decorator';
import type { AuthenticatedRequest } from '@/auth/interfaces/authenticated-request.interface';
import { assertAuthenticatedUser } from '@/auth/strategies/jwt.strategy';
import { DemoComicioService } from '@/demo-comicio/demo-comicio.service';
import { AvanzarComicioDemoDto } from '@/demo-comicio/dto/avanzar-comicio-demo.dto';
import { CrearComicioDemoDto } from '@/demo-comicio/dto/crear-comicio-demo.dto';
import { DemoComicioJobResponseDto } from '@/demo-comicio/dto/demo-comicio-job-response.dto';

@ApiTags('elecciones')
@AdminAuth()
@Controller('elecciones/demo')
export class DemoComicioController {
  constructor(private readonly demoComicioService: DemoComicioService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 5 * 1024 * 1024 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Crear comicio de prueba completo con padrón cargado y votación on-chain incluida',
    description:
      'Inicia la ejecución paso a paso equivalente a `npm run demo:comicio`: crea el comicio, categorías e importa el padrón por DNI en este paso inicial y devuelve un `stateToken` firmado para avanzar el resto del flujo mediante `POST /elecciones/demo/avanzar`.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary' },
        nombre: { type: 'string' },
        descripcion: { type: 'string' },
        observacionLogin: { type: 'string' },
        fechaInicio: { type: 'string' },
        fechaFin: { type: 'string' },
        tipoVotacion: { type: 'string', enum: ['POR_LISTA', 'POR_CANDIDATO'] },
        metodosAutenticacion: { type: 'string' },
        dnisExcluidos: { type: 'string' },
        cantidadVotos: { type: 'number' },
      },
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Paso inicial completado y stateToken devuelto',
    type: DemoComicioJobResponseDto,
  })
  async iniciarComicioDemo(
    @UploadedFile() archivo: Express.Multer.File,
    @Body() body: CrearComicioDemoDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<DemoComicioJobResponseDto> {
    const user = assertAuthenticatedUser(request.user);
    return this.demoComicioService.iniciarCreacionDemo(archivo, body, {
      actorId: user.sub,
      ipOrigen: this.resolveClientIp(request),
    });
  }

  @Post('avanzar')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Avanzar la creación paso a paso de un comicio de prueba usando el stateToken firmado',
  })
  @ApiResponse({
    status: 200,
    description: 'Progreso actualizado de la ejecución demo',
    type: DemoComicioJobResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Token de continuación inválido o expirado',
  })
  async avanzarComicioDemo(
    @Body() body: AvanzarComicioDemoDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<DemoComicioJobResponseDto> {
    const user = assertAuthenticatedUser(request.user);
    return this.demoComicioService.avanzarCreacionDemo(body.stateToken, {
      actorId: user.sub,
      ipOrigen: this.resolveClientIp(request),
    });
  }

  private resolveClientIp(request: AuthenticatedRequest): string {
    const forwarded = request.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.length > 0) {
      return forwarded.split(',')[0]?.trim() ?? 'unknown';
    }
    return request.ip ?? 'unknown';
  }
}
