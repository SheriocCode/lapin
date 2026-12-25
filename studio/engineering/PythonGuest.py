import json
import sys

def evaluate():
    data = json.loads(sys.stdin.buffer.readline())
    points = memoryview(sys.stdin.buffer.read()).cast('f')
    body = "def proposal(input, points):\n" + "\n".join(
        "    " + line for line in data['code'].splitlines())
    scope = {}
    try:
        exec(compile(body, '<proposal>', 'exec'), scope)
        result = scope['proposal'](data['input'], points)
        return json.dumps(result, allow_nan=False, separators=(',', ':'))
    except BaseException as error:
        line = error.lineno if isinstance(error, SyntaxError) else 0
        tb = error.__traceback__
        while tb:
            if tb.tb_frame.f_code.co_filename == '<proposal>':
                line = tb.tb_lineno
            tb = tb.tb_next
        return json.dumps({'guestError': type(error).__name__, 'line': max(0, line - 1)})

sys.stdout.write(evaluate())
