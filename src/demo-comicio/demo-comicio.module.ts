import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from '@/audit/audit.module';
import { AutoridadElectoral } from '@/auth/entities/autoridad-electoral.entity';
import { BlockchainModule } from '@/blockchain/blockchain.module';
import { CategoriasModule } from '@/categoria/categoria.module';
import { DemoComicioController } from '@/demo-comicio/demo-comicio.controller';
import { DemoComicioService } from '@/demo-comicio/demo-comicio.service';
import { CandidatoModule } from '@/eleccion/candidato/candidato.module';
import { ConfiguracionComicioModule } from '@/eleccion/configuracion-comicio/configuracion-comicio.module';
import { EleccionesModule } from '@/eleccion/eleccion.module';
import { ListaModule } from '@/eleccion/lista/lista.module';
import { EscrutinioModule } from '@/escrutinio/escrutinio.module';
import { PadronModule } from '@/padron/padron.module';
import { VotoModule } from '@/voto/voto.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([AutoridadElectoral]),
    AuditModule,
    EleccionesModule,
    CategoriasModule,
    ListaModule,
    CandidatoModule,
    ConfiguracionComicioModule,
    PadronModule,
    BlockchainModule,
    VotoModule,
    EscrutinioModule,
  ],
  controllers: [DemoComicioController],
  providers: [DemoComicioService],
})
export class DemoComicioModule {}
