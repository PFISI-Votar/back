import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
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
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AdminAuth } from '@/auth/decorators/admin-auth.decorator';
import type { AuthenticatedRequest } from '@/auth/interfaces/authenticated-request.interface';
import { assertAuthenticatedUser } from '@/auth/strategies/jwt.strategy';
import { DemoComicioService } from '@/demo-comicio/demo-comicio.service';
import { CrearComicioDemoDto } from '@/demo-comicio/dto/crear-comicio-demo.dto';
import { DemoComicioJobResponseDto } from '@/demo-comicio/dto/demo-comicio-job-response.dto';

@ApiTags('elecciones')
@AdminAuth()
@Controller('elecciones/demo')
export class DemoComicioController {
  constructor(private readonly demoComicioService: DemoComicioService) {}

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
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
      'Inicia la ejecución asíncrona equivalente a `npm run demo:comicio`: crea el comicio, categorías, listas, candidatos con imágenes, importa el padrón por DNI, oficializa, publica la raíz Merkle, abre el comicio, emite votos firmados on-chain excluyendo los DNIs protegidos y verifica los resultados.',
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
    status: 202,
    description: 'Ejecución de comicio demo iniciada',
    type: DemoComicioJobResponseDto,
  })
  iniciarComicioDemo(
    @UploadedFile() archivo: Express.Multer.File,
    @Body() body: CrearComicioDemoDto,
    @Req() request: AuthenticatedRequest,
  ): DemoComicioJobResponseDto {
    const user = assertAuthenticatedUser(request.user);
    return this.demoComicioService.iniciarCreacionDemo(archivo, body, {
      actorId: user.sub,
      ipOrigen: this.resolveClientIp(request),
    });
  }

  @Get(':jobId')
  @ApiOperation({
    summary:
      'Consultar progreso y resultado de la creación de un comicio de prueba',
  })
  @ApiParam({ name: 'jobId', type: String })
  @ApiResponse({
    status: 200,
    description: 'Estado actual del job demo',
    type: DemoComicioJobResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Job no encontrado' })
  obtenerEstado(
    @Param('jobId', ParseUUIDPipe) jobId: string,
  ): DemoComicioJobResponseDto {
    return this.demoComicioService.obtenerEstadoJob(jobId);
  }

  private resolveClientIp(request: AuthenticatedRequest): string {
    const forwarded = request.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.length > 0) {
      return forwarded.split(',')[0]?.trim() ?? 'unknown';
    }
    return request.ip ?? 'unknown';
  }
}
