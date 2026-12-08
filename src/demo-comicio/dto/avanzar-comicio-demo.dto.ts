import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';

export class AvanzarComicioDemoDto {
  @ApiProperty({
    description:
      'Token firmado devuelto por POST /elecciones/demo o POST /elecciones/demo/avanzar',
  })
  @IsString()
  @IsNotEmpty()
  stateToken: string;
}
