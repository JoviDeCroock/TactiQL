import { Component, PureComponent } from 'react';
import { startQuery, type Todo } from '../graphql';

// Class components (the owner's feedback of Dec 11, #4): one diagnostic per class, naming
// class components, for reads of this.props in render, in a method, destructured, and handed to a helper.
class TodoRow extends Component<{ todo: Todo }> {
  render() {
    return <li>{this.props.todo.text} by {this.props.todo.author?.name}</li>;
  }
}

function byline(props: { todo: Todo }) {
  return props.todo.author?.name ?? '';
}

class TodoCard extends PureComponent<{ todo: Todo }> {
  title() {
    return this.props.todo.text;
  }
  render() {
    const { todo } = this.props;
    return <p>{this.title()} {todo.done ? 'done' : ''} {byline(this.props)}</p>;
  }
}

export function ClassList() {
  const todos = startQuery().todos({ limit: 3 });
  return <ul>{todos.map((todo) => <TodoRow todo={todo} />)}{todos.map((todo) => <TodoCard todo={todo} />)}</ul>;
}

// this.props handed to a helper, and spread into a function component: one more place of the class.
class TodoLine extends Component<{ todo: Todo }> {
  render() {
    return <p>{byline(this.props)}<Line {...this.props} /></p>;
  }
}

function Line(props: { todo: Todo }) {
  return <b>{props.todo.text}</b>;
}

export function LineList() {
  const todos = startQuery().todos({ limit: 3 });
  return <ul>{todos.map((todo) => <TodoLine todo={todo} />)}</ul>;
}
