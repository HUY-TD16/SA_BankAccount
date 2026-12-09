"""Generate the Kaggle config from the repository's nginx config."""
import re
import os
import signal
import subprocess
from pathlib import Path


def stop_processes(processes):
    for process in processes.values():
        try:
            os.killpg(process.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
    for process in processes.values():
        try:
            process.wait(timeout=15)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait(timeout=5)
    processes.clear()


def nginx_conf(source, runtime, output):
    def replace(old, new):
        nonlocal source
        assert source.count(old) == 1, old
        source = source.replace(old, new, 1)

    def quoted(path):
        return '"' + str(path).replace('\\', '\\\\').replace('"', '\\"') + '"'

    replace('auth-api:3000', '127.0.0.1:3001')
    replace('core-api:3000', '127.0.0.1:3002')
    replace('listen 80;', 'listen 127.0.0.1:3000;')
    directives = '\n    log_format route \'$request_uri $status $upstream_addr\';\n'
    directives += '    access_log ' + quoted(output / 'nginx-access.log') + ' route;\n'
    for kind in ('client_body', 'proxy', 'fastcgi', 'uwsgi', 'scgi'):
        directives += '    ' + kind + '_temp_path ' + quoted(runtime / kind) + ';\n'
    replace('http {', 'http {' + directives)
    return ('daemon off;\npid ' + quoted(runtime / 'nginx.pid') + ';\nerror_log ' +
            quoted(output / 'nginx-error.log') + ';\n' + source)


def self_check(source):
    result = nginx_conf(source, Path('/tmp/bank-nginx'), Path('/tmp/bank-output'))
    for directive in ('limit_req_zone', 'limit_req_status', 'limit_req', 'error_page', 'return', 'add_header'):
        pattern = r'^[ \t]*' + directive + r'[ \t]+.*;$'
        assert re.findall(pattern, source, re.M) == re.findall(pattern, result, re.M), directive
    for upstream in ('auth-api:3000', 'core-api:3000', 'listen 80;'):
        try:
            nginx_conf(source.replace(upstream, 'changed'), Path('/tmp/run'), Path('/tmp/out'))
        except AssertionError:
            pass
        else:
            raise AssertionError('Missing replacement was accepted: ' + upstream)
    assert 'daemon off;' in result and 'listen 127.0.0.1:3000;' in result
    return result


if __name__ == '__main__':
    print(self_check((Path(__file__).resolve().parents[2] / 'nginx/nginx.conf').read_text()))
