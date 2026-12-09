import pino from 'pino';
export function createLogger(level = 'info', name = 'wa-bot') {
    return pino({
        name,
        level,
        transport: {
            target: 'pino-pretty',
            options: {
                colorize: true,
                translateTime: 'SYS:yyyy-mm-dd HH:MM:ss',
                ignore: 'pid,hostname',
            },
        },
    });
}
//# sourceMappingURL=logger.js.map